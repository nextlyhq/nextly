/**
 * What a row held when a change began, read under the exclusive lock the
 * change holds on it until it commits: the only baseline a "what changed"
 * record may be computed against.
 *
 * A record that names what a change moved compares the change's write with
 * what the row held before it. Read without the lock, or outside the change's
 * transaction, that baseline can be one another request has already changed:
 * a value set back to what this read saw records nothing, and a value that
 * did not move is recorded as moved. Read under the lock, inside the
 * transaction, no other writer of the row can commit between the read and
 * the write.
 *
 * Both ways in take that lock with the mechanisms the services already use,
 * and are the only ways to make a `LockedBaseline`: its constructor is
 * private, so a value read any other way does not type-check where a
 * recorder asks for one.
 *
 * - `LockedBaseline.read` takes a Drizzle select through `readUnderRowLock`'s
 *   exclusive use, as `lockSecurityActor` locks an account: `FOR UPDATE` on
 *   PostgreSQL and MySQL.
 * - `LockedBaseline.select` takes an adapter transaction's `select` with
 *   `forUpdate` forced on, as `lockRow` and the webhook services' live-row
 *   reads lock a row.
 *
 * Both are locking reads, so on MySQL they read what is committed now, not
 * the snapshot an earlier plain read of the transaction fixed. SQLite takes
 * no row lock: the change's transaction opened with `BEGIN IMMEDIATE`, which
 * already keeps every other writer out until it commits.
 *
 * What the type cannot see is which row a read locks: a caller reads the row
 * its change writes, or the row that every writer of the changed rows locks
 * first, as a role's row stands for what it grants.
 *
 * @module shared/lib/locked-baseline
 */
import type {
  SelectOptions,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";

import {
  readUnderRowLock,
  type LockableRead,
  type RowLockServer,
} from "./row-lock";

/** A row's values as read under the change's exclusive lock on it. */
export class LockedBaseline<T> {
  private constructor(readonly value: T) {}

  /** `query`, a Drizzle select in the change's transaction, run under `FOR UPDATE`. */
  static async read<R>(
    query: LockableRead<R>,
    server: RowLockServer
  ): Promise<LockedBaseline<R>> {
    return new LockedBaseline(
      await readUnderRowLock(query, server, "exclusive")
    );
  }

  /** The rows of `table` that `options` selects in `tx`, under `FOR UPDATE`. */
  static async select<R>(
    tx: Pick<TransactionContext, "select">,
    table: string,
    options: Omit<SelectOptions, "forUpdate" | "forShare">
  ): Promise<LockedBaseline<R[]>> {
    return new LockedBaseline(
      await tx.select<R>(table, { ...options, forUpdate: true })
    );
  }

  /** What `derive` makes of `baseline`'s values, still a locked baseline. */
  static derive<T, U>(
    baseline: LockedBaseline<T>,
    derive: (value: T) => U
  ): LockedBaseline<U> {
    return new LockedBaseline(derive(baseline.value));
  }
}
