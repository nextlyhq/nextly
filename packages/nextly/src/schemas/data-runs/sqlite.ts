/**
 * `nextly_data_runs` on SQLite. See `postgres.ts` for what each column is
 * for. `database/sqlite-core-tables.ts` creates the same table for a SQLite
 * database bootstrapped without migrations.
 *
 * JSON is stored as text and times as integer timestamps, as on
 * `nextly_jobs`.
 *
 * @module schemas/data-runs/sqlite
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { DATA_RUNS_TABLE } from "./table-name";
import type { DataRunRunner, DataRunState } from "./types";

export const nextlyDataRunsSqlite = sqliteTable(
  DATA_RUNS_TABLE,
  {
    id: text("id")
      .primaryKey()
      .notNull()
      .$defaultFn(() => crypto.randomUUID()),
    kind: text("kind").notNull(),
    state: text("state").$type<DataRunState>().notNull(),
    stage: text("stage"),
    counts: text("counts", { mode: "json" }),
    position: text("position", { mode: "json" }),
    input: text("input", { mode: "json" }),
    step: integer("step").notNull().default(0),
    planDigest: text("plan_digest"),
    startedBy: text("started_by"),
    onBehalfOf: text("on_behalf_of"),
    siteRole: text("site_role"),
    backupId: text("backup_id"),
    runsIn: text("runs_in").$type<DataRunRunner>().notNull(),
    runnerId: text("runner_id"),
    runnerAttempt: integer("runner_attempt"),
    heldUntil: integer("held_until", { mode: "timestamp" }),
    cancelRequestedAt: integer("cancel_requested_at", { mode: "timestamp" }),
    noRunnerAt: integer("no_runner_at", { mode: "timestamp" }),
    error: text("error"),
    result: text("result", { mode: "json" }),
    queuedAt: integer("queued_at", { mode: "timestamp" }).notNull(),
    startedAt: integer("started_at", { mode: "timestamp" }),
    endedAt: integer("ended_at", { mode: "timestamp" }),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  t => [
    index("ndr_state_queued_idx").on(t.state, t.queuedAt),
    index("ndr_kind_queued_idx").on(t.kind, t.queuedAt),
  ]
);
