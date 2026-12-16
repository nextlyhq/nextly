/**
 * `nextly_held_writes` on SQLite. See `postgres.ts` for what each column is
 * for. `database/sqlite-core-tables.ts` creates the same table for a SQLite
 * database bootstrapped without migrations.
 *
 * JSON is stored as text and times as integer timestamps, as on
 * `nextly_jobs`.
 *
 * @module schemas/held-writes/sqlite
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

import { HELD_WRITES_TABLE } from "./table-name";

export const nextlyHeldWritesSqlite = sqliteTable(
  HELD_WRITES_TABLE,
  {
    runId: text("run_id").notNull(),
    scopeKind: text("scope_kind").notNull(),
    scopeSlug: text("scope_slug").notNull(),
    entryId: text("entry_id").notNull(),
    action: text("action").notNull(),
    expires: text("expires", { mode: "json" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  table => [
    primaryKey({
      columns: [table.runId, table.scopeKind, table.scopeSlug, table.entryId],
    }),
  ]
);
