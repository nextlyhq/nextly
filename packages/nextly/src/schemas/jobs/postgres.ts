/**
 * `nextly_jobs` - PostgreSQL.
 *
 * The canonical column list; `./mysql.ts` and `./sqlite.ts` mirror it with
 * their own types. `id` uses the client-side UUID pattern (text +
 * `$defaultFn`) for cross-dialect parity with the other system tables.
 *
 * ## Why the lease, and not `FOR UPDATE SKIP LOCKED`
 *
 * `locked_by`/`locked_until` express the claim in ORDINARY columns, so one
 * implementation serves all three dialects. `SKIP LOCKED` is stronger and
 * exists on PostgreSQL and MySQL; SQLite has no such clause, and Nextly ships
 * a SQLite adapter. `nextly_webhook_deliveries` made the same trade for the
 * same reason and has run on it in production, so this inherits a decision
 * rather than re-opening one.
 *
 * ## Why `dedupe_key` is nullable AND unique
 *
 * All three dialects allow unlimited NULLs in a unique index, so a job that
 * names no dedupe key is never deduplicated while a job that names one can be
 * enqueued exactly once. `nextly_versions.draft_key` relies on the same
 * property. This is what makes duplicate suppression a DATABASE constraint
 * rather than a read-then-write: a periodic sweep and a queue trigger can both
 * try to enqueue the same work, and the second insert is refused rather than
 * prevented by a check that another writer could interleave with.
 *
 * @module schemas/jobs/postgres
 */

import { pgTable, text, integer, timestamp, jsonb } from "drizzle-orm/pg-core";
import type { PgBuildExtraConfigColumns } from "drizzle-orm/pg-core";

import {
  NEXTLY_JOBS_INDEXES,
  pgIndexes,
} from "../_internal/core-indexes-postgres";

import type { JobState } from "./types";

/** `nextly_jobs` columns, a fresh builder record per call (see `core-table-contributions`). */
export function nextlyJobsPgColumns() {
  return {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),

    /** Which registered job type runs this row. */
    slug: text("slug").notNull(),
    /** The handler's input, opaque to this domain. */
    input: jsonb("input"),

    state: text("state").$type<JobState>().notNull(),

    // NULL means "as soon as a trigger sees it". A stored placeholder would be
    // indistinguishable from a job deliberately scheduled for the epoch.
    runAt: timestamp("run_at", { withTimezone: true }),

    // The identity the handler acts AS. NULL means the job genuinely acts as
    // nobody (webhook delivery reads nothing access-controlled); it does NOT
    // mean "system". A row whose id is set but no longer resolves is a
    // terminal failure, never a downgrade to this NULL case.
    runAsUserId: text("run_as_user_id"),

    // See the module note: nullable, unique, and the reason duplicate
    // suppression is a constraint rather than a check.
    dedupeKey: text("dedupe_key"),

    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),

    // The lease. Taken inside a transaction, released before the work runs (a
    // handler must never hold a row lock), and fenced on write so a runner
    // whose lease expired cannot record an outcome over its successor's.
    lockedBy: text("locked_by"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),

    /** Why a `failed` row failed. Surfaced in the admin. */
    lastError: text("last_error"),

    // When a person cancelled this job while an attempt was running. The
    // attempt is not interrupted: the runner reads this when it records the
    // outcome, so a success stays a success and a failure ends the job as
    // `cancelled` instead of being retried. NULL on every other row.
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),

    // Who retried or cancelled this job, and when: a short JSON list kept as
    // text, the latest last, which the jobs screen shows on the row. Text on
    // every dialect, so each stores and reads it the same way. NULL until a
    // person acts on the job.
    personActions: text("person_actions"),

    // The dedupe key a failed job held before its failure released it, kept
    // so a person's Retry gives the same job its key back: the retried job is
    // the same work, and a newer copy queued under the key meanwhile is found
    // by the unique index rather than run twice. NULL on every other row.
    releasedDedupeKey: text("released_dedupe_key"),

    // A recurring job that keeps failing (see `domains/jobs/job-stuck`). The
    // fingerprint of the last failed attempt, so two failures can be told to
    // be the same error; when the job ran out of attempts and became Stuck,
    // kept on the row that stays queued under its dedupe key; and the
    // fingerprint last reported and when, so the same error is reported
    // once and a changed one at most once a day. NULL on every other row,
    // and on every row written before these columns existed.
    errorFingerprint: text("error_fingerprint"),
    stuckSince: timestamp("stuck_since", { withTimezone: true }),
    alertedFingerprint: text("alerted_fingerprint"),
    alertedAt: timestamp("alerted_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true })
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$defaultFn(() => new Date())
      .notNull(),
  };
}

/** `nextly_jobs` indexes, from `NEXTLY_JOBS_INDEXES`. */
export function nextlyJobsPgExtraConfig(
  table: PgBuildExtraConfigColumns<ReturnType<typeof nextlyJobsPgColumns>>
) {
  return pgIndexes(NEXTLY_JOBS_INDEXES, table);
}

export const nextlyJobsPg = pgTable(
  "nextly_jobs",
  nextlyJobsPgColumns(),
  nextlyJobsPgExtraConfig
);

export type NextlyJobPg = typeof nextlyJobsPg.$inferSelect;
export type NextlyJobInsertPg = typeof nextlyJobsPg.$inferInsert;
