/**
 * `nextly_data_runs` on MySQL. See `postgres.ts` for what each column is for.
 *
 * Ids are `varchar(191)`, as `users.id` is on MySQL. `json` columns hold the
 * counts, position, input, result and what the run was started with: MySQL
 * stores them in its binary JSON form with longtext-class limits, so a large
 * result is not cut short.
 * `datetime(3)` keeps the milliseconds, as the other core tables do.
 *
 * @module schemas/data-runs/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  datetime,
  index,
  int,
  json,
  longtext,
  mysqlTable,
  text,
  varchar,
} from "drizzle-orm/mysql-core";

import { DATA_RUNS_TABLE } from "./table-name";
import type { DataRunRunner, DataRunState } from "./types";

export const nextlyDataRunsMysql = mysqlTable(
  DATA_RUNS_TABLE,
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    kind: varchar("kind", { length: 191 }).notNull(),
    state: varchar("state", { length: 32 }).$type<DataRunState>().notNull(),
    // Text, as on the other dialects: a kind names its stages freely.
    stage: text("stage"),
    counts: json("counts"),
    position: json("position"),
    input: json("input"),
    step: int("step").notNull().default(0),
    planDigest: varchar("plan_digest", { length: 191 }),
    startedBy: varchar("started_by", { length: 191 }),
    startedWith: json("started_with"),
    onBehalfOf: varchar("on_behalf_of", { length: 191 }),
    siteRole: varchar("site_role", { length: 191 }),
    backupId: varchar("backup_id", { length: 191 }),
    runsIn: varchar("runs_in", { length: 16 }).$type<DataRunRunner>().notNull(),
    // A job id with its generation and attempt, or a CLI process's id:
    // longer than a UUID.
    runnerId: varchar("runner_id", { length: 191 }),
    heldUntil: datetime("held_until", { fsp: 3 }),
    cancelRequestedAt: datetime("cancel_requested_at", { fsp: 3 }),
    // Unbounded, as on the other dialects: a step's error text is a kind's
    // own, and MySQL's TEXT would refuse one past 64 KB and leave the run
    // running instead of failed.
    error: longtext("error"),
    result: json("result"),
    queuedAt: datetime("queued_at", { fsp: 3 }).notNull(),
    startedAt: datetime("started_at", { fsp: 3 }),
    endedAt: datetime("ended_at", { fsp: 3 }),
    updatedAt: datetime("updated_at", { fsp: 3 }).notNull(),
  },
  t => [
    index("ndr_state_queued_idx").on(t.state, t.queuedAt),
    index("ndr_kind_queued_idx").on(t.kind, t.queuedAt),
  ]
);
