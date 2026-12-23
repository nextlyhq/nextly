/**
 * A site's own on/off switch, kept in `nextly_meta` and changed by a person
 * in the admin: the one flow the usage-data switch (`usage-data/switch`) and
 * the "Email system alerts" setting (`notices/system-alert-emails`) change
 * theirs through, so how a change wins, loses to another made at the same
 * moment, and records itself is decided in one place.
 *
 * Each switch keeps its own record, its own reading of it and its own lock;
 * a change refused under a lock is refused by the switch's own module before
 * it gets here.
 *
 * @module domains/meta/stored-switch
 * @experimental
 */

import { randomUUID } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";

import type { MetaEntry, MetaService } from "./services/meta-service";

/**
 * What a switch change reads and writes through.
 *
 * @experimental
 */
export interface StoredSwitchChangeDeps {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  /** Runs `work` in one transaction, handing it the transaction's executor. */
  transaction: <T>(work: (executor: unknown) => Promise<T>) => Promise<T>;
  /**
   * Writes the change's activity row on the change's own transaction, so the
   * row commits with it and one that cannot be written undoes it. Called once
   * per change that moved the switch, never for one that left it as it was.
   */
  recordChange: (actor: RequestActor, executor: unknown) => Promise<void>;
}

/** What every change writes into a switch's record, whatever else it keeps. */
interface StoredSwitchChange {
  /** Random per attempt, so a change can tell its own write from another's. */
  changeId: string;
  enabled: boolean;
  changedAt: string;
  /** Who made it, by kind and id, or no one. */
  changedBy: { type: string; id: string } | null;
}

/**
 * How one switch is stored and read.
 *
 * @experimental
 */
export interface StoredSwitchShape<
  TRecord extends { changeId: string },
  TState extends { enabled: boolean },
> {
  key: string;
  /** The stored record, or `null` for no row or a value this never wrote. */
  storedOf: (entry: MetaEntry) => TRecord | null;
  /** How a stored record, or its absence, reads while nothing locks it. */
  stateOf: (stored: TRecord | null) => TState;
  /** The record a change writes: the change, and whatever else it keeps. */
  recordOf: (change: StoredSwitchChange) => TRecord;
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
export function storedSwitchTransaction(
  adapter: Pick<DrizzleAdapter, "transaction">
): StoredSwitchChangeDeps["transaction"] {
  return work =>
    adapter.transaction(tx => work(tx.getDrizzle()), {
      retryCount: LOST_RACE_RETRIES,
    });
}

/**
 * Turn a switch on or off for `actor`.
 *
 * The switch and its activity row (`recordChange`) are one transaction. The
 * stored record is read locked where the database can lock it, and moved by
 * compare-and-set from exactly the value read (or inserted only if still
 * absent), so two changes at once cannot both win: the other finds the
 * switch already as it asked, and changes and records nothing, or finds it
 * moved the other way and is told to reload. A switch already as asked
 * changes and records nothing.
 *
 * @experimental
 */
export async function changeStoredSwitch<
  TRecord extends { changeId: string },
  TState extends { enabled: boolean },
>(
  deps: StoredSwitchChangeDeps,
  shape: StoredSwitchShape<TRecord, TState>,
  input: { enabled: boolean; actor: RequestActor; now?: Date }
): Promise<{ changed: boolean; state: TState }> {
  const { meta } = deps;
  const { key } = shape;
  return deps.transaction(async tx => {
    const entry = await meta.getEntry(key, tx, { lock: true });
    const current = shape.stateOf(shape.storedOf(entry));
    if (current.enabled === input.enabled) {
      return { changed: false, state: current };
    }
    const next = shape.recordOf({
      changeId: randomUUID(),
      enabled: input.enabled,
      changedAt: (input.now ?? new Date()).toISOString(),
      changedBy:
        input.actor.id === undefined
          ? null
          : { type: input.actor.type, id: input.actor.id },
    });
    let moved: boolean;
    if (entry.present) {
      moved = await meta.compareAndSet(key, entry.value, next, tx);
    } else {
      await meta.insertIfAbsent(key, next, tx);
      // Judged by its own `changeId`: another change's insert can store the
      // very same values in the same instant.
      moved =
        shape.storedOf(await meta.getEntry(key, tx))?.changeId ===
        next.changeId;
    }
    if (!moved) {
      // Another change landed between the read and the write.
      const now = shape.stateOf(shape.storedOf(await meta.getEntry(key, tx)));
      if (now.enabled === input.enabled) return { changed: false, state: now };
      throw NextlyError.conflict({
        reason: "version",
        logContext: { key, requested: input.enabled },
      });
    }
    await deps.recordChange(input.actor, tx);
    return { changed: true, state: shape.stateOf(next) };
  });
}
