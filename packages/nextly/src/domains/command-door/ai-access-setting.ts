/**
 * Reading and changing the site's AI access setting.
 *
 * Read: the level in force, the level stored, the switch holding it at Off,
 * and when it last changed ({@link readAIAccess}); and the level in force
 * alone, which everything that decides what an agent may do asks
 * ({@link effectiveAIAccessLevel}).
 *
 * Changed only by {@link changeAIAccess}, the one writer: there is no config
 * key, Direct API call, operation or CLI command that writes the setting, so
 * a person in the admin is the only way it moves. A change is refused while
 * the AI lock holds the level at Off, before anything is read or written.
 * Otherwise, in one transaction: the stored record is read locked, moved by
 * compare-and-set from exactly what was read, recorded in the activity log
 * and emailed to every owner, so all of it commits together or none of it
 * does.
 *
 * @module domains/command-door/ai-access-setting
 * @experimental
 */

import { randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";
import { aiLockedBy } from "../ai/ai-switch";
import type { MetaService } from "../meta/services/meta-service";

import {
  AI_ACCESS_LEVEL_LABELS,
  AI_ACCESS_META_KEY,
  aiAccessLockOf,
  aiAccessStateOf,
  storedAIAccessOf,
  type AIAccessLevel,
  type AIAccessLock,
  type AIAccessState,
  type StoredAIAccess,
} from "./ai-access-level";

/** The switch holding the level at Off on this site now, or null. */
function currentLock(): AIAccessLock | null {
  return aiAccessLockOf(aiLockedBy());
}

/**
 * Whether a boot has decided the AI lock, as `recordAILock` in
 * `domains/ai/ai-switch` keeps it on `globalThis`. Before one has, the
 * config's `ai: "off"` is not known yet: only the environment can be read.
 */
function aiLockDecided(): boolean {
  const record = globalThis as { __nextly_aiLockedOff?: boolean };
  return record.__nextly_aiLockedOff !== undefined;
}

/**
 * How the setting reads now.
 *
 * @experimental
 */
export async function readAIAccess(
  meta: Pick<MetaService, "getEntry">
): Promise<AIAccessState> {
  const lockedBy = currentLock();
  const entry = await meta.getEntry(AI_ACCESS_META_KEY);
  return aiAccessStateOf(storedAIAccessOf(entry), lockedBy);
}

/**
 * The level in force now, and the switch holding it at Off. Under the lock
 * it is Off with no database read; otherwise it is the stored level, read
 * on every call, so a change applies to the next thing that asks.
 *
 * Off, too, with no database read, while no boot has decided the lock: a
 * config's `ai: "off"` is known only once a boot has read the config, and
 * asked before then the answer must never be a level the config may forbid.
 *
 * @experimental
 */
export async function effectiveAIAccessLevel(
  meta: Pick<MetaService, "getEntry">
): Promise<Pick<AIAccessState, "level" | "lockedBy">> {
  const lockedBy = currentLock();
  const { level } =
    lockedBy === null && aiLockDecided()
      ? await readAIAccess(meta)
      : aiAccessStateOf(null, lockedBy);
  return { level, lockedBy };
}

/** One change a person asks for: from the level they saw, to another. */
export interface AIAccessChange {
  from: AIAccessLevel;
  to: AIAccessLevel;
}

/** What {@link changeAIAccess} reads and writes through. */
export interface AIAccessChangeDeps {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  /** Runs `work` in one transaction of the adapter's. */
  transaction: <T>(work: (tx: TransactionContext) => Promise<T>) => Promise<T>;
  /**
   * Writes the change's activity row on the change's own Drizzle handle, so
   * a row that cannot be written undoes the change. Called once per change
   * that moved the level, never for one that left it as it was.
   */
  recordChange: (
    change: AIAccessChange & { actor: RequestActor },
    db: unknown
  ) => Promise<void>;
  /**
   * Queues the owners' email on the change's own transaction, so it exists
   * only if the change commits. Called once per change that moved the level.
   */
  notifyOwners: (
    change: AIAccessChange & { at: Date; changeId: string },
    tx: TransactionContext
  ) => Promise<void>;
}

/**
 * Refuse a change while the AI lock holds the level at Off, naming the
 * switch: nothing in the admin or the API lifts it.
 */
function refuseUnderLock(lockedBy: AIAccessLock, change: AIAccessChange) {
  const where =
    lockedBy === `ai: "off"`
      ? `ai: "off" is set in the site's Nextly config`
      : `${lockedBy} is set where the site is deployed`;
  return NextlyError.conflict({
    reason: "state",
    message: `AI access is held at Off because ${where}, so it can't be changed here.`,
    logContext: { lockedBy, from: change.from, to: change.to },
  });
}

/**
 * Refuse a change made from a level that is no longer the stored one:
 * someone else changed it since the person read it.
 */
function refuseStale(current: AIAccessLevel, change: AIAccessChange) {
  return NextlyError.conflict({
    reason: "version",
    message: `AI access was changed to ${AI_ACCESS_LEVEL_LABELS[current]} by someone else. Reload to see it, then choose again.`,
    logContext: { current, from: change.from, to: change.to },
  });
}

/**
 * Change the level for `actor`, from the level they saw (`from`) to `to`.
 *
 * Refused while the AI lock holds it at Off, before anything is read or
 * written. Then, in one transaction: the stored record is read locked where
 * the database can lock it; a level already at `to` changes and records
 * nothing; a level other than `from` is refused as changed by someone else;
 * otherwise it is moved by compare-and-set from exactly the value read (or
 * inserted only if still absent), and its activity row and the owners'
 * email are written in the same transaction. Two changes at once cannot
 * both win: the other finds the level already as it asked, or is refused.
 *
 * @experimental
 */
export async function changeAIAccess(
  deps: AIAccessChangeDeps,
  input: AIAccessChange & { actor: RequestActor; now?: Date }
): Promise<{ changed: boolean; state: AIAccessState }> {
  const lockedBy = currentLock();
  if (lockedBy !== null) throw refuseUnderLock(lockedBy, input);
  const { meta } = deps;
  const key = AI_ACCESS_META_KEY;
  return deps.transaction(async tx => {
    const db = tx.getDrizzle();
    const entry = await meta.getEntry(key, db, { lock: true });
    const current = aiAccessStateOf(storedAIAccessOf(entry), null);
    if (current.level === input.to) return { changed: false, state: current };
    if (current.level !== input.from) throw refuseStale(current.level, input);
    const at = input.now ?? new Date();
    const next: StoredAIAccess = {
      changeId: randomUUID(),
      level: input.to,
      changedAt: at.toISOString(),
      changedBy: changedByOf(input.actor),
      via: "settings",
    };
    const moved = entry.present
      ? await meta.compareAndSet(key, entry.value, next, db)
      : await insertedAs(meta, next, db);
    if (!moved) {
      // Another change landed between the read and the write.
      const now = aiAccessStateOf(
        storedAIAccessOf(await meta.getEntry(key, db)),
        null
      );
      if (now.level === input.to) return { changed: false, state: now };
      throw refuseStale(now.level, input);
    }
    await deps.recordChange(
      { actor: input.actor, from: current.level, to: input.to },
      db
    );
    await deps.notifyOwners(
      { from: current.level, to: input.to, at, changeId: next.changeId },
      tx
    );
    return { changed: true, state: aiAccessStateOf(next, null) };
  });
}

/** Who a change names as its maker: their kind and id, or no one. */
function changedByOf(actor: RequestActor): StoredAIAccess["changedBy"] {
  return actor.id === undefined ? null : { type: actor.type, id: actor.id };
}

/**
 * Insert `value` if the key is absent, and whether this insert is the one
 * that landed: judged by its own `changeId`, since another request's insert
 * can store the very same level in the same instant.
 */
async function insertedAs(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  value: StoredAIAccess,
  db: unknown
): Promise<boolean> {
  await meta.insertIfAbsent(AI_ACCESS_META_KEY, value, db);
  const landed = storedAIAccessOf(await meta.getEntry(AI_ACCESS_META_KEY, db));
  return landed?.changeId === value.changeId;
}
