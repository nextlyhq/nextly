/**
 * `tolerantly` passes over a read that names a table or column the database
 * does not have, whether or not the transaction keeps savepoints: TiDB's,
 * through the MySQL adapter, keeps none, and there a missing column must not
 * fail the delete it is read for. Any other failure is still the caller's.
 *
 * What would separate this from a plausible broken guard: a read that fails
 * for another reason passed over too (the second case), and the savepoint
 * path's own behaviour left as it was (the third).
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { describe, expect, it, vi } from "vitest";

import { tolerantly } from "../capture-incoming";

/** A mysql2 error as thrown: the string code and the numeric errno. */
function mysqlError(message: string, code: string, errno: number): Error {
  return Object.assign(new Error(message), { code, errno });
}

const missingColumn = () =>
  mysqlError(
    "Unknown column 'page' in 'where clause'",
    "ER_BAD_FIELD_ERROR",
    1054
  );

/** A transaction that keeps no savepoints, as TiDB's does not. */
const withoutSavepoints = {} as TransactionContext;

describe("tolerantly", () => {
  it("passes over a missing column where the transaction keeps no savepoints", async () => {
    await expect(
      tolerantly(withoutSavepoints, () => Promise.reject(missingColumn()))
    ).resolves.toBeUndefined();
  });

  it("fails on any other error where the transaction keeps no savepoints", async () => {
    const other = mysqlError(
      "Lock wait timeout exceeded",
      "ER_LOCK_WAIT_TIMEOUT",
      1205
    );
    await expect(
      tolerantly(withoutSavepoints, () => Promise.reject(other))
    ).rejects.toBe(other);
  });

  it("rolls back to its savepoint and passes over a missing column where there is one", async () => {
    const tx = {
      savepoint: vi.fn(async () => {}),
      rollbackToSavepoint: vi.fn(async () => {}),
      releaseSavepoint: vi.fn(async () => {}),
    } as unknown as TransactionContext;
    await expect(
      tolerantly(tx, () => Promise.reject(missingColumn()))
    ).resolves.toBeUndefined();
    expect(tx.rollbackToSavepoint).toHaveBeenCalledTimes(1);
  });
});
