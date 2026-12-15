/**
 * `nextly_held_writes` on MySQL. See `postgres.ts` for what each column is
 * for.
 *
 * @module schemas/held-writes/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  datetime,
  json,
  mysqlTable,
  primaryKey,
  varchar,
} from "drizzle-orm/mysql-core";

import { HELD_WRITES_TABLE } from "./table-name";

export const nextlyHeldWritesMysql = mysqlTable(
  HELD_WRITES_TABLE,
  {
    // A run id is a UUID; slugs and entry ids are held to 255 characters
    // where the other system tables keep them, which keeps the key well
    // inside MySQL's 3072-byte index limit.
    runId: varchar("run_id", { length: 36 }).notNull(),
    scopeKind: varchar("scope_kind", { length: 16 }).notNull(),
    scopeSlug: varchar("scope_slug", { length: 255 }).notNull(),
    entryId: varchar("entry_id", { length: 255 }).notNull(),
    action: varchar("action", { length: 16 }).notNull(),
    expires: json("expires"),
    createdAt: datetime("created_at", { fsp: 3 })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  table => [
    primaryKey({
      columns: [table.runId, table.scopeKind, table.scopeSlug, table.entryId],
    }),
  ]
);
