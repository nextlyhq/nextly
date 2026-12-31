/**
 * `nextly_data_runs` — one row per long data run (a backup, restore, export,
 * import, pull, push, importer run, and the like), PostgreSQL.
 *
 * The run page and `nextly jobs` read only this row, so it holds everything
 * they show:
 *
 * - `kind` says which registered run kind does the work; `input` is that
 *   kind's input, as the run was started with it.
 * - `state`, `stage` and `counts` (done and total, JSON) are its progress;
 *   `position` (JSON) is where its next step starts. Positions are written
 *   only together with the work that reached them.
 * - `step` counts the steps saved so far, and fences the save: a step is
 *   saved only if the row still holds the step number it started from, so a
 *   runner that lost its turn cannot write over its successor's position.
 * - `plan_digest`, `started_by`, `on_behalf_of`, `site_role` and `backup_id`
 *   say what was planned, by whom, for whom, with what role, and which backup
 *   was taken first. The people are ids without a foreign key: a run's record
 *   outlives an account deleted later, as an activity record does.
 * - `started_with` (JSON) is the credential a person started it with, by kind
 *   and id (or the session epoch of an admin session, which has no id), and
 *   the rights the run goes on needing: what every pass judges again before
 *   its first step. Never a token. Null where no person's credential started
 *   it. Beside a `started_by`, null means a version of Nextly that recorded
 *   no credential wrote the row, and such a run takes no step.
 * - `runs_in` is `jobs` (the site's jobs runner) or `local` (the CLI's own
 *   process). `runner_id` names the one runner allowed to take its steps
 *   while it runs, unique to one execution: a jobs pass's job id, the
 *   generation a person's Retry starts and the attempt in it
 *   (`<job id>#<generation>.<attempt>`), the next pass's job id once a run is
 *   handed to it, or the CLI process. Taking the run up sets it, every step's
 *   save is fenced on it, and a pass that runs out of time hands it to the
 *   next pass in the transaction that queues that pass, so two passes never
 *   work one run at once. `held_until` is until when that runner holds it,
 *   renewed at every saved step; once it lapses, the runner has stopped.
 * - `cancel_requested_at` is when a person asked it to stop; the runner stops
 *   at the end of its current step.
 * - `error` is why a failed run failed; `result` (JSON) is what a finished run
 *   produced.
 *
 * Times carry their time zone. `id` is a client-side UUID, as on the other
 * system tables.
 *
 * @module schemas/data-runs/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { DATA_RUNS_TABLE } from "./table-name";
import type { DataRunRunner, DataRunState } from "./types";

export const nextlyDataRunsPg = pgTable(
  DATA_RUNS_TABLE,
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    kind: text("kind").notNull(),
    state: text("state").$type<DataRunState>().notNull(),
    stage: text("stage"),
    counts: jsonb("counts"),
    position: jsonb("position"),
    input: jsonb("input"),
    step: integer("step").notNull().default(0),
    planDigest: text("plan_digest"),
    startedBy: text("started_by"),
    startedWith: jsonb("started_with"),
    onBehalfOf: text("on_behalf_of"),
    siteRole: text("site_role"),
    backupId: text("backup_id"),
    runsIn: text("runs_in").$type<DataRunRunner>().notNull(),
    runnerId: text("runner_id"),
    heldUntil: timestamp("held_until", { withTimezone: true }),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    error: text("error"),
    result: jsonb("result"),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  t => [
    // Runs in some states, newest first, for a list filtered by state.
    index("ndr_state_queued_idx").on(t.state, t.queuedAt),
    // Runs of one kind, newest first, for a list filtered by kind.
    index("ndr_kind_queued_idx").on(t.kind, t.queuedAt),
  ]
);
