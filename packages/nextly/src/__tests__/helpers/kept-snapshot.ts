// The level a test names for a transaction whose plain reads must answer from
// the snapshot its first read took, on MySQL. Nextly opens its MySQL
// transactions at READ COMMITTED, where every read is fresh, so a test of a
// read that must not depend on that (a locking read, a read made after a lock)
// opens its transaction at REPEATABLE READ, as a site or its server may keep
// it: at READ COMMITTED a plain read in its place would pass too. PostgreSQL
// refuses a write over a row changed since such a snapshot, and SQLite runs one
// writer at a time, so both keep their default.
import type { TransactionOptions } from "@nextlyhq/adapter-drizzle/types";

import type { TestDialect } from "../../plugins/test-nextly";

export function keptSnapshot(
  dialect: TestDialect
): Pick<TransactionOptions, "isolationLevel"> | undefined {
  return dialect === "mysql"
    ? { isolationLevel: "repeatable read" }
    : undefined;
}
