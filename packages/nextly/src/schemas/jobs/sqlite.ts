/**
 * `nextly_jobs` - SQLite.
 *
 * Mirrors `./postgres.ts` column for column; see that module for why the claim
 * is a lease rather than `FOR UPDATE SKIP LOCKED` — this dialect is the reason
 * — and why `dedupe_key` is nullable and unique.
 *
 * @module schemas/jobs/sqlite
 */

import type { BuildColumns } from "drizzle-orm";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

import {
  NEXTLY_JOBS_INDEXES,
  sqliteIndexes,
} from "../_internal/core-indexes-sqlite";

import type { JobState } from "./types";

/** `nextly_jobs` columns, a fresh builder record per call (see `core-table-contributions`). */
export function nextlyJobsSqliteColumns() {
  return {
    id: text("id")
      .primaryKey()
      .notNull()
      .$defaultFn(() => crypto.randomUUID()),

    slug: text("slug").notNull(),
    input: text("input", { mode: "json" }),

    state: text("state").$type<JobState>().notNull(),

    runAt: integer("run_at", { mode: "timestamp" }),

    runAsUserId: text("run_as_user_id"),

    dedupeKey: text("dedupe_key"),

    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp" }),

    lockedBy: text("locked_by"),
    lockedUntil: integer("locked_until", { mode: "timestamp" }),

    lastError: text("last_error"),

    // See `./postgres.ts`: a running job's cancel mark, and the list of
    // person actions as JSON text.
    cancelRequestedAt: integer("cancel_requested_at", { mode: "timestamp" }),
    personActions: text("person_actions"),
    // See `./postgres.ts`.
    releasedDedupeKey: text("released_dedupe_key"),
    // See `./postgres.ts`: a Stuck job's marks.
    errorFingerprint: text("error_fingerprint"),
    stuckSince: integer("stuck_since", { mode: "timestamp" }),
    alertedFingerprint: text("alerted_fingerprint"),
    alertedAt: integer("alerted_at", { mode: "timestamp" }),

    createdAt: integer("created_at", { mode: "timestamp" })
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .$defaultFn(() => new Date())
      .notNull(),
  };
}

/** `nextly_jobs` indexes, from `NEXTLY_JOBS_INDEXES`. */
export function nextlyJobsSqliteExtraConfig(
  table: BuildColumns<
    "nextly_jobs",
    ReturnType<typeof nextlyJobsSqliteColumns>,
    "sqlite"
  >
) {
  return sqliteIndexes(NEXTLY_JOBS_INDEXES, table);
}

export const nextlyJobsSqlite = sqliteTable(
  "nextly_jobs",
  nextlyJobsSqliteColumns(),
  nextlyJobsSqliteExtraConfig
);

export type NextlyJobSqlite = typeof nextlyJobsSqlite.$inferSelect;
export type NextlyJobInsertSqlite = typeof nextlyJobsSqlite.$inferInsert;
