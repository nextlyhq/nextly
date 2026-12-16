/**
 * `nextly_held_writes` — one row per entry or Single a data run wrote, held
 * until the run ends, PostgreSQL.
 *
 * A run's writes send nothing per entry while it runs: no webhook, no
 * in-process content event, no cache expiry. Each write leaves a row here
 * instead, in the write's own transaction, so a step that rolls back leaves
 * none and a run resumed on another process still finds every one. When the
 * run ends, its end counts the rows for the one `data.imported` event and a
 * job expires the cached reads they name, once, then removes them.
 *
 * - `run_id` is the data run's id (`nextly_data_runs.id`), without a foreign
 *   key: the rows go when the run ends, and a run record outlives them.
 * - `scope_kind` (`collection` or `single`), `scope_slug` and `entry_id` name
 *   what was written; together with the run they are the key, so writing the
 *   same document twice in one run keeps one row.
 * - `action` is `created` for a document new to the site, `updated` for one
 *   the run wrote over: what the run's counts are made of.
 * - `expires` (JSON) is the cache intent the write would have flushed at once
 *   (`{ tags, paths? }`), or null where the collection or Single opts out.
 *
 * The canonical column list; `./mysql.ts` and `./sqlite.ts` mirror it with
 * their own types.
 *
 * @module schemas/held-writes/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { HELD_WRITES_TABLE } from "./table-name";

export const nextlyHeldWritesPg = pgTable(
  HELD_WRITES_TABLE,
  {
    runId: text("run_id").notNull(),
    scopeKind: text("scope_kind").notNull(),
    scopeSlug: text("scope_slug").notNull(),
    entryId: text("entry_id").notNull(),
    action: text("action").notNull(),
    expires: jsonb("expires"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  table => [
    // The run first, so its end reads and removes its rows on the key alone.
    primaryKey({
      columns: [table.runId, table.scopeKind, table.scopeSlug, table.entryId],
    }),
  ]
);
