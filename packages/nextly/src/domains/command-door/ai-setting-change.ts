/**
 * The one way a site's AI settings change: the access level
 * (`ai-access-setting`) and who may connect AI apps (`ai-app-connectors-setting`).
 *
 * In one transaction: the stored record is read locked where the database can
 * lock it; a setting already as asked changes and records nothing; one that is
 * no longer what the person saw is refused as changed by someone else;
 * otherwise it is moved by compare-and-set from exactly the value read (or
 * inserted only if still absent), and its activity row and the owners' email
 * are written in the same transaction, so all of it commits together or none
 * of it does. Two changes at once cannot both win.
 *
 * @module domains/command-door/ai-setting-change
 * @experimental
 */

import { randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import type { RequestActor } from "../../auth/request-actor";
import type { NextlyError } from "../../errors/nextly-error";
import type { MetaService } from "../meta/services/meta-service";

/** A meta entry as it is read. */
type Entry = Awaited<ReturnType<MetaService["getEntry"]>>;

/** What a change reads and writes through. */
export interface SettingChangeStore {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  /** Runs `work` in one transaction of the adapter's. */
  transaction: <T>(work: (tx: TransactionContext) => Promise<T>) => Promise<T>;
}

/** One change, as its setting describes it. */
export interface SettingChange<State> {
  key: string;
  /** The setting's own part of the record to store. */
  value: Record<string, unknown>;
  read: (entry: Entry) => State;
  /** Whether the setting is already as this change asks. */
  isAsked: (current: State) => boolean;
  /** Whether it is still what the person saw. */
  isSeen: (current: State) => boolean;
  refuseStale: (current: State) => NextlyError;
  /** Writes the activity row and queues the owners' email, in `tx`. */
  record: (
    moved: { from: State; at: Date; changeId: string },
    tx: TransactionContext
  ) => Promise<void>;
  actor: RequestActor;
  now?: Date;
}

/** Make `change`, or refuse it: see the module's own account. */
export async function changeStoredSetting<State>(
  { meta, transaction }: SettingChangeStore,
  change: SettingChange<State>
): Promise<{ changed: boolean; state: State }> {
  const { key, read, actor } = change;
  return transaction(async tx => {
    const db = tx.getDrizzle();
    const entry = await meta.getEntry(key, db, { lock: true });
    const from = read(entry);
    if (change.isAsked(from)) return { changed: false, state: from };
    if (!change.isSeen(from)) throw change.refuseStale(from);
    const at = change.now ?? new Date();
    const next = {
      ...change.value,
      changeId: randomUUID(),
      changedAt: at.toISOString(),
      changedBy:
        actor.id === undefined ? null : { type: actor.type, id: actor.id },
      via: "settings",
    };
    const moved = entry.present
      ? await meta.compareAndSet(key, entry.value, next, db)
      : await insertedAs(meta, key, next, db);
    if (!moved) {
      // Another change landed between the read and the write.
      const now = read(await meta.getEntry(key, db));
      if (change.isAsked(now)) return { changed: false, state: now };
      throw change.refuseStale(now);
    }
    await change.record({ from, at, changeId: next.changeId }, tx);
    return { changed: true, state: read({ present: true, value: next }) };
  });
}

/**
 * Insert `value` if the key is absent, and whether this insert is the one
 * that landed: judged by its own `changeId`, since another request's insert
 * can store the very same value in the same instant.
 */
async function insertedAs(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  key: string,
  value: { changeId: string },
  db: unknown
): Promise<boolean> {
  await meta.insertIfAbsent(key, value, db);
  const landed = await meta.getEntry(key, db);
  const { data } = z
    .object({ changeId: z.string() })
    .safeParse(landed.present ? landed.value : null);
  return data?.changeId === value.changeId;
}
