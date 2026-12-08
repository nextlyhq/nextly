/**
 * The site's "Share anonymous usage data" switch: where it starts, when the
 * server locks it, how it reads, and how a person changes it.
 *
 * Three inputs, kept apart:
 *
 * - the stored choice, `usage.enabled` in `nextly_meta`, with when, by whom
 *   and how it last changed;
 * - where an unset switch starts: on, unless the installer wrote the person's
 *   "no" into the project's environment (`NEXTLY_USAGE_DATA_START=off`). That
 *   answer only sets the start and never locks the switch;
 * - the lock: `NEXTLY_TELEMETRY_DISABLED` or `DO_NOT_TRACK` set on the server,
 *   read by the usage-data package's own site guard, so the switch and what a
 *   site would send can never disagree about which variable counts. A lock is
 *   reported beside the stored choice, never written into it: removing the
 *   variable gives back whatever the switch held.
 *
 * The usage-data package is loaded only when the lock is asked, never with
 * this module, so the request handler's own module graph does not grow by it.
 *
 * @module domains/usage-data/switch
 * @experimental
 */

import { randomUUID } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";
import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";

type Env = Readonly<Record<string, string | undefined>>;

/** A server variable that locks the switch off, by its name. */
export type UsageLock = "DO_NOT_TRACK" | "NEXTLY_TELEMETRY_DISABLED";

/**
 * How the switch was last set: in Settings, or by the first administrator's
 * choice when the account was made, on the screen (`first-admin`) or
 * headless (`first-admin-headless`).
 */
const VIA = ["settings", "first-admin", "first-admin-headless"] as const;
type UsageSwitchVia = (typeof VIA)[number];

/**
 * The stored record, parsed at the database boundary. `changeId` is the
 * change that wrote it, random per attempt, so a request can tell its own
 * write from another's that stored the same values in the same instant.
 */
const StoredSwitch = z.object({
  changeId: z.string(),
  enabled: z.boolean(),
  changedAt: z.string(),
  changedBy: z.object({ type: z.string(), id: z.string() }).nullable(),
  via: z.enum(VIA),
});
type StoredSwitch = z.infer<typeof StoredSwitch>;

/**
 * The record {@link storeFirstAdminSwitch} wrote, answered so a caller can
 * later tell whether the stored switch is still the one it wrote.
 *
 * @experimental
 */
export type FirstAdminSwitchRecord = StoredSwitch;

/**
 * How the switch reads: the stored choice (or where an unset one starts),
 * the variable locking it, and when and how it last changed. Never who: the
 * activity row names them, to whoever may read settings.
 *
 * @experimental
 */
export interface UsageSwitchState {
  enabled: boolean;
  lockedBy: UsageLock | null;
  changedAt: string | null;
  via: UsageSwitchVia | null;
}

/**
 * Where an unset switch starts: off only where the installer wrote the
 * person's "no" (`off`, in any case, around any whitespace); on otherwise.
 *
 * @experimental
 */
export function usageSwitchStart(env: Env): boolean {
  return env.NEXTLY_USAGE_DATA_START?.trim().toLowerCase() !== "off";
}

/**
 * The server variable locking the switch off, or `null`. The site guard's
 * answer with the switch on: a variable is the only reason it gives that a
 * person set on the server, so a test runner or `CI`, which keep a site from
 * sending but are not a person's choice, lock nothing. Where both variables
 * are set, the one the guard names.
 *
 * @experimental
 */
export async function usageLock(env: Env): Promise<UsageLock | null> {
  const { resolveSiteUsage } = await import("@nextlyhq/telemetry");
  const decision = resolveSiteUsage({ env, switchOn: true });
  return decision.reason === "DO_NOT_TRACK" ||
    decision.reason === "NEXTLY_TELEMETRY_DISABLED"
    ? decision.reason
    : null;
}

/** The stored record, or `null` for no row or a value this never wrote. */
function storedSwitchOf(
  entry: Awaited<ReturnType<MetaService["getEntry"]>>
): StoredSwitch | null {
  if (!entry.present) return null;
  const parsed = StoredSwitch.safeParse(entry.value);
  return parsed.success ? parsed.data : null;
}

/** How a stored record (or its absence) reads under `lockedBy`. */
function stateOf(
  stored: StoredSwitch | null,
  env: Env,
  lockedBy: UsageLock | null
): UsageSwitchState {
  return stored
    ? {
        enabled: stored.enabled,
        lockedBy,
        changedAt: stored.changedAt,
        via: stored.via,
      }
    : { enabled: usageSwitchStart(env), lockedBy, changedAt: null, via: null };
}

/**
 * How the switch reads now.
 *
 * @experimental
 */
export async function readUsageSwitch(
  meta: Pick<MetaService, "getEntry">,
  env: Env
): Promise<UsageSwitchState> {
  const [entry, lockedBy] = await Promise.all([
    meta.getEntry(USAGE_META_KEYS.enabled),
    usageLock(env),
  ]);
  return stateOf(storedSwitchOf(entry), env, lockedBy);
}

/**
 * How many times a change that lost to one made at the same moment is run
 * again. Each runs after the adapter's wait, longer each time, by when the
 * winner has committed and the run again finds its row.
 */
const LOST_RACE_RETRIES = 3;

/**
 * The transaction a switch change runs in: the adapter's own, so a deadlock
 * or a serialization failure is run again under the adapter's one retry
 * policy, handing the work the transaction's Drizzle handle, on which the
 * switch and its activity row are both written.
 *
 * Two first changes of an unset switch have no row to lock, and on MySQL
 * each locked read takes a gap lock the other's insert then waits on: one is
 * ended as a deadlock. Run again, it finds the winner's row and changes and
 * records nothing, or is told to reload.
 *
 * @experimental
 */
export function usageSwitchTransaction(
  adapter: Pick<DrizzleAdapter, "transaction">
): UsageSwitchChangeDeps["transaction"] {
  return work =>
    adapter.transaction(tx => work(tx.getDrizzle()), {
      retryCount: LOST_RACE_RETRIES,
    });
}

/**
 * Where the first-admin screen's switch starts, and the server variable
 * locking it. `startsOn` is the same answer an unset switch reads as, so the
 * screen shows what is stored when the person leaves it alone.
 *
 * @experimental
 */
export async function firstAdminUsageStart(
  env: Env
): Promise<{ startsOn: boolean; lockedBy: UsageLock | null }> {
  return { startsOn: usageSwitchStart(env), lockedBy: await usageLock(env) };
}

/**
 * Store the first administrator's choice from the first-admin screen, as the
 * account is made, through {@link storeFirstAdminSwitch}, the one writer of a
 * first administrator's switch.
 *
 * The choice sent is kept as given: the installer's "no" only set where the
 * switch started, so a person who ticked it again is stored on. With no
 * choice sent (an older screen, a direct call) it is stored where the switch
 * starts. While a server variable locks it, the screen could not change it,
 * so it is stored where it starts rather than as the forced off: removing the
 * variable later gives back the person's or the installer's setting.
 *
 * Answers how to take the choice back, for a setup whose account is then not
 * made: the record cannot share the account's own transaction, so it is
 * written first and undone on failure, under the setup claim that keeps any
 * other first-admin write out meanwhile.
 *
 * @experimental
 */
export async function saveFirstAdminChoice(
  meta: Pick<
    MetaService,
    "set" | "getEntry" | "compareAndSet" | "deleteIfEquals"
  >,
  input: { requested: boolean | undefined; env: Env; now?: Date }
): Promise<{ undo: () => Promise<void> }> {
  const lockedBy = await usageLock(input.env);
  const enabled =
    lockedBy === null && input.requested !== undefined
      ? input.requested
      : usageSwitchStart(input.env);
  const before = await meta.getEntry(USAGE_META_KEYS.enabled);
  const written = await storeFirstAdminSwitch(meta, {
    enabled,
    via: "first-admin",
    now: input.now,
  });
  return {
    // Puts back what was there, or nothing, for a setup whose account was
    // not made after all, and only while the stored switch is still the
    // record this save wrote (its own `changeId`): a record anyone else has
    // written since is never overwritten or removed.
    undo: async () => {
      if (before.present) {
        await meta.compareAndSet(
          USAGE_META_KEYS.enabled,
          written,
          before.value
        );
      } else {
        await meta.deleteIfEquals(USAGE_META_KEYS.enabled, written);
      }
    },
  };
}

/** What {@link changeUsageSwitch} reads and writes through. */
export interface UsageSwitchChangeDeps {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  /** Runs `work` in one transaction, handing it the transaction's executor. */
  transaction: <T>(work: (executor: unknown) => Promise<T>) => Promise<T>;
  /**
   * Writes the change's activity row, on the change's own transaction, so the
   * row commits with it and one that cannot be written undoes it. Called once
   * per change that moved the switch, never for one that left it as it was.
   */
  recordChange: (actor: RequestActor, executor: unknown) => Promise<void>;
}

/**
 * Turn the switch on or off for `actor`.
 *
 * Refused while a server variable locks it, in either direction, before
 * anything is read or written: the admin cannot change a locked switch, and
 * neither can the API.
 *
 * The switch and its activity row (`recordChange`) are one transaction. The
 * stored switch is read locked where the database can lock it, and moved by
 * compare-and-set from the exact value read (or inserted only if still
 * absent), so two changes at once cannot both win: the other finds the
 * switch already as it asked, and changes and records nothing, or finds it
 * moved the other way and is told to reload. A switch already as asked
 * changes and records nothing.
 *
 * @experimental
 */
export async function changeUsageSwitch(
  deps: UsageSwitchChangeDeps,
  input: { enabled: boolean; actor: RequestActor; env: Env; now?: Date }
): Promise<{ changed: boolean; state: UsageSwitchState }> {
  const lockedBy = await usageLock(input.env);
  if (lockedBy !== null) {
    throw NextlyError.conflict({
      reason: "state",
      message: `Usage data is off because ${lockedBy} is set on the server, so it can't be changed here.`,
      logContext: { lockedBy, requested: input.enabled },
    });
  }
  const { meta } = deps;
  const key = USAGE_META_KEYS.enabled;
  return deps.transaction(async tx => {
    const entry = await meta.getEntry(key, tx, { lock: true });
    const current = stateOf(storedSwitchOf(entry), input.env, null);
    if (current.enabled === input.enabled) {
      return { changed: false, state: current };
    }
    const next: StoredSwitch = {
      changeId: randomUUID(),
      enabled: input.enabled,
      changedAt: (input.now ?? new Date()).toISOString(),
      changedBy:
        input.actor.id === undefined
          ? null
          : { type: input.actor.type, id: input.actor.id },
      via: "settings",
    };
    const moved = entry.present
      ? await meta.compareAndSet(key, entry.value, next, tx)
      : await insertedAs(meta, key, next, tx);
    if (!moved) {
      // Another change landed between the read and the write.
      const now = stateOf(
        storedSwitchOf(await meta.getEntry(key, tx)),
        input.env,
        null
      );
      if (now.enabled === input.enabled) return { changed: false, state: now };
      throw NextlyError.conflict({
        reason: "version",
        logContext: { key, requested: input.enabled },
      });
    }
    await deps.recordChange(input.actor, tx);
    return { changed: true, state: stateOf(next, input.env, null) };
  });
}

/**
 * Insert `value` under `key` if absent, and whether this insert is the one
 * that landed: judged by its own `changeId`, since another request's insert
 * can store the very same values in the same instant.
 */
async function insertedAs(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  key: string,
  value: StoredSwitch,
  tx: unknown
): Promise<boolean> {
  await meta.insertIfAbsent(key, value, tx);
  const landed = storedSwitchOf(await meta.getEntry(key, tx));
  return landed?.changeId === value.changeId;
}

/**
 * Store the switch as the first administrator's account is made: `enabled`
 * as given, with `via` saying how that account was made, and no one's id,
 * since the account does not exist yet. Overwrites any value already there,
 * because the first administrator is the one who decides. Records no
 * activity row: a starting value is not a change anyone made.
 *
 * @experimental
 */
export async function storeFirstAdminSwitch(
  meta: Pick<MetaService, "set">,
  input: {
    enabled: boolean;
    via: Exclude<UsageSwitchVia, "settings">;
    now?: Date;
  }
): Promise<FirstAdminSwitchRecord> {
  const record: StoredSwitch = {
    changeId: randomUUID(),
    enabled: input.enabled,
    changedAt: (input.now ?? new Date()).toISOString(),
    changedBy: null,
    via: input.via,
  };
  await meta.set(USAGE_META_KEYS.enabled, record);
  return record;
}
