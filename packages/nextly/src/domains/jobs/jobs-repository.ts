/**
 * Repository for `nextly_jobs`.
 *
 * The only place in the domain that writes SQL. Column names are the Drizzle
 * property names (camelCase) on reads; the adapter maps them to snake_case,
 * and writes name the snake_case column directly, matching how the webhook
 * delivery claim addresses its own lease columns.
 *
 * ## Why the claim is a lease and not `FOR UPDATE SKIP LOCKED`
 *
 * `SKIP LOCKED` is a stronger claim and exists on PostgreSQL and MySQL. SQLite
 * has no such clause and Nextly ships a SQLite adapter, so expressing the
 * claim in ORDINARY columns is what lets ONE implementation serve all three
 * dialects. `nextly_webhook_deliveries` made this exact trade and has run on
 * it; this inherits the decision rather than re-opening it.
 *
 * ## Why `enqueue` does not check before it inserts
 *
 * Duplicate suppression is a UNIQUE constraint, and the insert is allowed to
 * fail. Reading for an existing row and then inserting is the shape that lets
 * two writers interleave and both be told they won — the defect already filed
 * as `plugins-cannot-compare-and-set-through-direct-api`. A periodic sweep and
 * a queue trigger enqueueing the same work concurrently is the ordinary case
 * here, not an exotic one, so the rule has to hold where the database enforces
 * it.
 *
 * @module domains/jobs/jobs-repository
 */

import type {
  SelectOptions,
  TransactionContext,
  UpdateOptions,
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors";
import type { JobState } from "../../schemas/jobs/types";
import { isUniqueViolation } from "../../shared/lib/unique-violation";

import { normalizeJobSlug } from "./job-registry";
import {
  endSetAsideJobIn,
  recordJobRunIn,
  type JobRunEnd,
} from "./job-run-row";
import { JOBS_TABLE } from "./jobs-table";
import { MAX_PORTABLE_KEY_LENGTH } from "./portable-key";

const JOBS = JOBS_TABLE;

/** The longest value every supported dialect can store in an indexed column. */

/**
 * The transaction surface the lease claim needs (subset of the adapter tx).
 *
 * `where` and `options` name the ADAPTER's own types rather than restating
 * their shape. A restated `{ column, op, value }` looks equivalent and is not:
 * the adapter constrains the operator and the parameter, so a hand-written copy
 * is a different type that the real transaction context does not satisfy —
 * which the compiler reports at the call site, a long way from the mistake.
 *
 * `getDrizzle` is the transaction's own Drizzle handle: what a job's activity
 * row is written on, beside the write that ends the job, in the transaction
 * that write already holds (`job-run-row`), inside one of its savepoints
 * where it takes them, so a row that cannot be written never fails the end.
 */
export interface JobsTx
  extends Pick<
    TransactionContext,
    "getDrizzle" | "savepoint" | "rollbackToSavepoint" | "releaseSavepoint"
  > {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  update<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause,
    options?: UpdateOptions
  ): Promise<T[]>;
  /** As {@link JobsDatabase.updateCount}, on the transaction's connection. */
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;
  insert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options?: { returning?: string[] | "*" }
  ): Promise<T>;
  delete(table: string, where: WhereClause): Promise<number>;
}

/**
 * A transaction as the repository's own database: its reads and writes on
 * the transaction's connection, and a nested transaction that is the same
 * one. What a caller holding a transaction builds a repository on.
 */
export function jobsDatabaseIn(tx: JobsTx): JobsDatabase {
  return {
    select: (table, options) => tx.select(table, options),
    update: (table, data, where, options) =>
      tx.update(table, data, where, options),
    updateCount: (table, data, where) => tx.updateCount(table, data, where),
    insert: (table, data, options) => tx.insert(table, data, options),
    delete: (table, where) => tx.delete(table, where),
    transaction: fn => fn(tx),
  };
}

/**
 * The database surface this repository needs.
 *
 * Declared here rather than aliased from `VersionsDbApi` because it is
 * genuinely wider: that port has neither `transaction` nor a `forUpdate`
 * select, and the claim cannot be written without both. Widening the shared
 * port to fit would hand every one of its consumers a transaction capability
 * none of them asked for.
 */
export interface JobsDatabase {
  insert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options?: { returning?: string[] | "*" }
  ): Promise<T>;
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  // `returning` names COLUMNS or "*" — it is not a boolean. `finalize` depends
  // on the returned row count to know whether the fence let its write through,
  // so asking for rows in a way the adapter does not understand would make that
  // count meaningless.
  update<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause,
    options?: UpdateOptions
  ): Promise<T[]>;
  /**
   * Update and report how many rows CHANGED.
   *
   * Used by `finalize` instead of `update({ returning })`, because MySQL has no
   * RETURNING: the adapter emulates it by re-selecting with the original
   * predicate, and `finalize`'s predicate includes `locked_by` — which the same
   * write clears. The re-select therefore matches nothing and the fenced update
   * reports failure even when it succeeded. `updateCount` is the adapter's
   * documented path for a conditional update that moves a predicate column.
   */
  delete(table: string, where: WhereClause): Promise<number>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;
  transaction<T>(fn: (tx: JobsTx) => Promise<T>): Promise<T>;
}

/** One stored job, as the runner reads it. */
export interface JobRow {
  id: string;
  slug: string;
  input: unknown;
  state: JobState;
  runAt: Date | null;
  runAsUserId: string | null;
  dedupeKey: string | null;
  attemptCount: number;
  nextAttemptAt: Date | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
  lastError: string | null;
  /**
   * When a person cancelled the job while an attempt was running, or `null`.
   * The runner reads it when it records that attempt.
   */
  cancelRequestedAt: Date | null;
  /**
   * Who retried or cancelled the job and when, as the JSON text it is stored
   * in, or `null` before anyone has. `job-person-actions` reads it.
   */
  personActions: string | null;
  /**
   * The dedupe key the job held before failing for good released it, or
   * `null`. A person's Retry gives it back (`requeueFailed`).
   */
  releasedDedupeKey: string | null;
  /**
   * The fingerprint of the job's last failed attempt (`job-stuck`), or
   * `null` before any failure. A row written before the column existed reads
   * `null` too, as every one of the four columns below does.
   */
  errorFingerprint: string | null;
  /**
   * When a job that keeps trying ran out of attempts and became Stuck, or
   * `null`. A Stuck job is still `pending`, holds its dedupe key, and is
   * tried on a slow schedule until it works.
   */
  stuckSince: Date | null;
  /** The fingerprint last reported for this job, or `null` for none. */
  alertedFingerprint: string | null;
  /** When this job was last reported, or `null` for never. */
  alertedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The columns {@link JobsRepository.listRecent} actually selects.
 *
 * The single source for both the query's projection and the type it returns.
 * They were two lists before — `Omit<JobRow, "input">` beside a projection that
 * also left out `runAsUserId`, `dedupeKey` and `lockedBy` — so the type promised
 * three non-optional fields the query never returns, and a caller reading one
 * got `undefined` from a property the compiler said was a `string`. Adding a
 * column here now widens both at once; there is no second list to forget.
 */
const SUMMARY_COLUMNS = [
  "id",
  "slug",
  "state",
  "attemptCount",
  "runAt",
  "nextAttemptAt",
  "lockedUntil",
  "lastError",
  "cancelRequestedAt",
  "personActions",
  "stuckSince",
  "createdAt",
  "updatedAt",
] as const satisfies readonly (keyof JobRow)[];

/**
 * A Stuck job: still queued with the mark set. A discarded Stuck job keeps its
 * mark once cancelled, and must not count: newer discarded rows would
 * otherwise fill a window and push out the jobs a reader asked for. One
 * condition, so the list reads that narrow to Stuck jobs agree on which those
 * are.
 */
const IS_STUCK: NonNullable<WhereClause["and"]>[number] = {
  and: [
    { column: "state", op: "=", value: "pending" },
    { column: "stuckSince", op: "IS NOT NULL" },
  ],
};

/**
 * A job as a monitor needs it: exactly the columns the summary query selects.
 *
 * Projected from {@link JobRow} through {@link SUMMARY_COLUMNS}, so a column
 * renamed or removed there is a compile error rather than a field that quietly
 * arrives undefined. `input` is excluded because it is arbitrary caller data of
 * unbounded size that no list consumer reads; the other absentees are identity
 * and lease-holder columns a monitor has no use for.
 */
export type JobSummaryRow = Pick<JobRow, (typeof SUMMARY_COLUMNS)[number]>;

export interface NewJob {
  slug: string;
  input: unknown;
  /** `null` means "as soon as a trigger sees it". */
  runAt: Date | null;
  /** `null` means the job acts as nobody; it does NOT mean "as the system". */
  runAsUserId: string | null;
  /** `null` opts out of duplicate suppression entirely. */
  dedupeKey: string | null;
  now: Date;
}

export interface EnqueueResult {
  id: string;
  /** True when an equal `dedupeKey` already existed and `id` is that row's. */
  deduped: boolean;
}

/**
 * What a finished attempt did. `stuck`: a job that keeps trying ran out of
 * attempts (or was already Stuck and failed again): it stays `pending`
 * under its dedupe key, marked Stuck, due again at `nextAttemptAt`.
 */
export type FinalizeOutcome = "done" | "retry" | "failed" | "stuck";

/**
 * What {@link JobsRepository.finalizeOutcome} recorded: the attempt's own
 * outcome, or `cancelled` for a failed attempt of a job a person cancelled
 * while it ran.
 */
export type RecordedOutcome = FinalizeOutcome | "cancelled";

export interface FinalizeInput {
  id: string;
  /** The lease this runner holds. The write is fenced to it. */
  runnerId: string;
  outcome: FinalizeOutcome;
  /** Set only for `retry`; when the next attempt becomes due. */
  nextAttemptAt: Date | null;
  lastError: string | null;
  now: Date;
  /**
   * The attempt count to put back should the failure end the job as
   * `cancelled` (a person cancelled it): set when the attempt failed before
   * its handler started, which charges no attempt. Absent: the attempt ran,
   * and the count stays charged.
   */
  attemptCountIfCancelled?: number;
  /**
   * The dedupe key the claimed job holds, as it was read. A failure for good
   * keeps it as the released key, so a person's Retry can give the same job
   * the same key back. Absent or `null`: nothing to keep.
   */
  dedupeKey?: string | null;
  /**
   * The attempt's run, for the job's activity row: given, the write and the
   * row (or, for a retry, what the attempt changed so far) land in one
   * transaction (`job-run-row`). Absent (a sweep), the write is made alone.
   */
  run?: JobRunEnd;
  /** The fingerprint of this attempt's failure (`job-stuck`); none for a success. */
  errorFingerprint?: string;
  /**
   * For `stuck`: when the job became Stuck, kept from the row when it
   * already was, else this attempt's time.
   */
  stuckSince?: Date;
  /**
   * Set when this failure is reported: the record of the report, written in
   * the same fenced write, so only the runner whose write landed reports it.
   */
  alerted?: { fingerprint: string; at: Date };
}

/**
 * What {@link JobsRepository.claimForRun} found: the job claimed for this
 * runner; a job whose cancel it finished instead (a person cancelled it while
 * an attempt ran, and that runner stopped); or nothing to claim.
 */
export type ClaimForRun =
  | { kind: "claimed"; job: JobRow }
  | { kind: "cancelled"; job: JobRow }
  | { kind: "none" };

/** What {@link JobsRepository.confirmStart} found, just before a handler runs. */
export type StartConfirmation = "held" | "lost" | "cancelled";

/** A new job's row, as every path that adds one writes it. */
function newJobRow(id: string, input: NewJob): Record<string, unknown> {
  return {
    id,
    slug: input.slug,
    input: input.input ?? null,
    state: "pending" satisfies JobState,
    run_at: input.runAt,
    run_as_user_id: input.runAsUserId,
    dedupe_key: input.dedupeKey,
    attempt_count: 0,
    next_attempt_at: null,
    locked_by: null,
    locked_until: null,
    last_error: null,
    cancel_requested_at: null,
    person_actions: null,
    released_dedupe_key: null,
    error_fingerprint: null,
    stuck_since: null,
    alerted_fingerprint: null,
    alerted_at: null,
    created_at: input.now,
    updated_at: input.now,
  };
}

/**
 * The write that ends a job as `cancelled`, wherever it is ended from: a
 * person's Cancel, a running attempt's failure after one, or a claim that
 * finds one whose runner stopped. The lease and the schedule are cleared, so
 * nothing reads the row as running or due, and the dedupe key is released as
 * every terminal row releases it (see `finalize`). The last error is kept:
 * it is still why the job stopped working.
 */
function cancelledRow(now: Date): Record<string, unknown> {
  return {
    state: "cancelled" satisfies JobState,
    next_attempt_at: null,
    locked_by: null,
    locked_until: null,
    dedupe_key: null,
    released_dedupe_key: null,
    updated_at: now,
  };
}

/**
 * Add a job inside a transaction the caller holds, so it exists only if that
 * transaction commits. The row is `newJobRow`'s, as `enqueue` writes it, and
 * the transaction's `insert` stores its `input` as JSON on every dialect, as
 * the pooled one does.
 *
 * Without a dedupe key: a duplicate-key refusal cannot be recovered from
 * inside the caller's transaction, since on PostgreSQL the failed insert
 * aborts it, and a job with no key never meets one. The slug is checked as
 * `enqueue` checks it.
 */
export async function enqueueInTransaction(
  tx: Pick<TransactionContext, "insert">,
  input: Omit<NewJob, "dedupeKey">
): Promise<{ id: string }> {
  const id = crypto.randomUUID();
  const row = newJobRow(id, {
    ...input,
    slug: normalizeJobSlug(input.slug),
    dedupeKey: null,
  });
  await tx.insert(JOBS, row, { returning: [] });
  return { id };
}

export class JobsRepository {
  constructor(private readonly db: JobsDatabase) {}

  /**
   * Add a job, or report that an equal one is already queued.
   *
   * The insert is attempted first and allowed to fail; see the module note on
   * why this is not a read-then-write.
   */
  async enqueue(input: NewJob): Promise<EnqueueResult> {
    // The SAME check `defineJob` applies, CALLED rather than restated. This is an
    // exported surface, so a caller can reach it with a slug that never went
    // through a definition — and when the two validators disagreed the gap did
    // not produce a rejected write, it produced an ACCEPTED one: `task: ""` was
    // refused at definition and stored here, giving a row whose slug no registry
    // lookup can match, deferred by every drain forever.
    //
    // Also the portable bound. MySQL stores a slug in varchar(191) — the widest
    // utf8mb4 value it will index — and refuses a longer one in strict mode
    // while PostgreSQL and SQLite accept it, so an unchecked slug works on two
    // dialects and throws on the third.
    const slug = normalizeJobSlug(input.slug);
    if (
      input.dedupeKey !== null &&
      input.dedupeKey.length > MAX_PORTABLE_KEY_LENGTH
    ) {
      throw NextlyError.invalidInput({
        message: `A job dedupe key may be at most ${MAX_PORTABLE_KEY_LENGTH} characters.`,
        logContext: { slug: input.slug, length: input.dedupeKey.length },
      });
    }

    // The NORMALISED slug is what gets stored, not the caller's original. A
    // validator that answers about one string while a different one is written
    // is not a validator.
    return this.insertOrDedupe({ ...input, slug }, true);
  }

  /**
   * One insert attempt, resolving a duplicate-key refusal.
   *
   * `mayRetry` is spent by the one case that deserves a second attempt: the row
   * holding the key vacated it between our failed insert and the read that
   * looked for it.
   */
  private async insertOrDedupe(
    input: NewJob,
    mayRetry: boolean
  ): Promise<EnqueueResult> {
    const id = crypto.randomUUID();
    try {
      await this.db.insert(JOBS, newJobRow(id, input));
      return { id, deduped: false };
    } catch (error) {
      // A duplicate key reaches here in one of several shapes and nested a
      // couple of wrappers deep; `isUniqueViolation` is the one place that
      // knows all of them. Deliberately NOT re-derived locally — there were
      // already three spellings of this question in the codebase, and a fourth
      // in this file is how they stay out of step.
      //
      // `database/errors.ts#toDbError` looks like the obvious choice and is the
      // wrong one: for SQLite it decides by matching the message, and by this
      // point the adapter has replaced the driver's message with the SQL
      // statement. Measured, not assumed.
      if (!isUniqueViolation(error)) throw error;
      // A job with no dedupe key can never reach this branch: all three
      // dialects treat NULL as distinct from NULL in a unique index, so such
      // rows never collide. Reaching here therefore means `dedupeKey` is set
      // and some row already holds it.
      const existing = await this.db.select<JobRow>(JOBS, {
        where: {
          and: [{ column: "dedupeKey", op: "=", value: input.dedupeKey }],
        },
        limit: 1,
      });
      const winner = existing[0];
      // The row that held the key is gone from under us — it reached a terminal
      // state and released the key, or was pruned, between the failed insert
      // and this read. Nothing is outstanding, so the caller's work is NOT a
      // duplicate and reporting it as one would drop it silently. Insert again.
      //
      // Once, not in a loop: a second collision means another writer is
      // actively winning the race, and that IS a live duplicate rather than a
      // vacated key.
      if (!winner) {
        if (!mayRetry) throw error;
        return this.insertOrDedupe(input, false);
      }
      return { id: winner.id, deduped: true };
    }
  }

  /**
   * Jobs whose time has come and whose lease is free, oldest first.
   *
   * Every predicate is applied by the DATABASE, before the limit. Filtering in
   * memory afterwards looks equivalent and is not: a page filled with rows that
   * are not yet due comes back, is filtered to nothing, and a runnable row
   * behind them is never reached — on this pass or any later one, because the
   * same rows fill the page every time. That is head-of-line blocking, and it
   * is permanent rather than transient.
   *
   * `nextly_webhook_deliveries` selects its due rows the same way, for the same
   * reason.
   */
  /**
   * The most recently touched jobs, for somebody watching the queue.
   *
   * Ordered by `updatedAt` rather than `createdAt`: what an operator wants to
   * see first is what most recently HAPPENED, and a job enqueued days ago that
   * failed a minute ago is the row that matters. Creation order would bury it
   * under newer work that has not run.
   *
   * Bounded by `limit` with no total alongside it, deliberately. The seam this
   * repository is written against offers no count, and a second query to
   * produce one would be a page-count that can disagree with the page it
   * labels. A caller that needs "the last N" is served; a caller that needs
   * true pagination should say so and get an offset-based method with a count
   * the same query produced.
   *
   * Terminal rows are pruned on a retention window — seven days by default —
   * so this is a recent-history view by construction rather than an archive.
   * A caller must not read an absent job as one that never ran.
   */
  async listRecent(input: {
    limit: number;
    /** Restrict to these states. Omitted means every state. */
    states?: readonly JobState[];
    /**
     * Restrict to one registered task. Omitted means every task.
     *
     * Applied in the QUERY rather than by the caller, and that is the whole
     * point of it: this method returns the most recent `limit` rows, so a
     * caller filtering afterwards is filtering a window that a busier task may
     * already have filled. Its own task's failure would then be absent from a
     * result that looks complete — a notice that stays silent about exactly the
     * thing it was mounted to report.
     */
    slug?: string;
    /**
     * Stuck jobs: `"only"` narrows the answer to them (within `states`),
     * `"also"` adds every one of them to the jobs `states` names. Applied in
     * the query, for the reason `slug` is.
     */
    stuck?: "only" | "also";
  }): Promise<JobSummaryRow[]> {
    // PROJECTED, deliberately. `input` is arbitrary caller data of unbounded
    // size and no consumer of this method reads it, so selecting it would let
    // anyone opening a monitor pull up to `limit` complete payloads out of the
    // database and into memory for nothing.
    return this.db.select<JobSummaryRow>(JOBS, {
      columns: [...SUMMARY_COLUMNS],
      ...(() => {
        // Typed as the adapter's where clause, so the shared Stuck condition fits beside these.
        const conditions: NonNullable<WhereClause["and"]> = [];
        if (input.states !== undefined && input.states.length > 0) {
          const inStates: NonNullable<WhereClause["and"]>[number] = {
            column: "state",
            op: "IN",
            value: [...input.states],
          };
          conditions.push(
            input.stuck === "also" ? { or: [inStates, IS_STUCK] } : inStates
          );
        }
        if (input.stuck === "only") conditions.push(IS_STUCK);
        if (input.slug !== undefined) {
          conditions.push({ column: "slug", op: "=", value: input.slug });
        }
        return conditions.length === 0 ? {} : { where: { and: conditions } };
      })(),
      orderBy: [{ column: "updatedAt", direction: "desc" }],
      limit: input.limit,
    });
  }

  /**
   * One page of jobs, newest first by when each was queued, for a list that
   * pages on with a cursor (`nextly jobs list`).
   *
   * Ordered by `createdAt`, then `id`, rather than `updatedAt` as
   * {@link listRecent} is: a job's `updatedAt` moves each time it is tried,
   * so a cursor on it would skip a job tried between two pages, or list it
   * twice. Creation never moves, so `before` (the last row of the page
   * before) continues exactly where that page ended. `exceptSlugs` leaves
   * out job types another list already shows, applied in the query so the
   * page still holds `limit` rows. Projected as {@link listRecent} is:
   * never `input`.
   */
  async listPage(input: {
    limit: number;
    /** Restrict to these states. Omitted means every state. */
    states?: readonly JobState[];
    /**
     * `"only"` narrows the page to Stuck jobs (within `states`), in the query:
     * Stuck is stored `pending`, so `states` alone would read every waiting
     * job to find the few that are Stuck.
     */
    stuck?: "only";
    /** Leave out jobs of these types. */
    exceptSlugs?: readonly string[];
    /** Only jobs queued before this one, in the page's order. */
    before?: { createdAt: Date; id: string };
  }): Promise<JobSummaryRow[]> {
    const conditions: NonNullable<WhereClause["and"]> = [];
    if (input.states !== undefined) {
      // No state asked for means no job, never every job.
      if (input.states.length === 0) return [];
      conditions.push({ column: "state", op: "IN", value: [...input.states] });
    }
    if (input.stuck === "only") conditions.push(IS_STUCK);
    if (input.exceptSlugs !== undefined && input.exceptSlugs.length > 0) {
      conditions.push({
        column: "slug",
        op: "NOT IN",
        value: [...input.exceptSlugs],
      });
    }
    if (input.before !== undefined) {
      conditions.push({
        or: [
          { column: "createdAt", op: "<", value: input.before.createdAt },
          {
            and: [
              { column: "createdAt", op: "=", value: input.before.createdAt },
              { column: "id", op: "<", value: input.before.id },
            ],
          },
        ],
      });
    }
    return this.db.select<JobSummaryRow>(JOBS, {
      columns: [...SUMMARY_COLUMNS],
      ...(conditions.length === 0 ? {} : { where: { and: conditions } }),
      orderBy: [
        { column: "createdAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit: input.limit,
    });
  }

  /**
   * Jobs a runner may claim now, oldest first.
   *
   * `ids` narrows the answer to those rows and changes nothing else: a row
   * named there is returned only when it is due and unheld by the same rule as
   * any other, which is what lets one job be run on demand without a second
   * definition of "due". `slug` narrows it the same way, to one job type, so
   * a caller asking whether that type's jobs are overdue reads this rule too.
   * `createdBy` narrows it to jobs created at or before that instant: asked
   * with an instant in the past, the answer is the jobs that have been due
   * since then at least, since a job with neither a schedule nor a retry is
   * due from the moment it was created.
   */
  async findDue(input: {
    now: Date;
    limit: number;
    ids?: readonly string[];
    slug?: string;
    createdBy?: Date;
  }): Promise<JobRow[]> {
    return this.db.select<JobRow>(JOBS, {
      where: {
        and: [
          ...(input.ids === undefined
            ? []
            : [{ column: "id", op: "IN" as const, value: [...input.ids] }]),
          ...(input.slug === undefined
            ? []
            : [{ column: "slug", op: "=" as const, value: input.slug }]),
          ...(input.createdBy === undefined
            ? []
            : [
                {
                  column: "createdAt",
                  op: "<=" as const,
                  value: input.createdBy,
                },
              ]),
          { column: "state", op: "=", value: "pending" },
          // `runAt` is the schedule and `nextAttemptAt` is the retry. Either
          // being unset means "no constraint from that side", which is why each
          // is a null-or-past pair rather than a single comparison.
          {
            or: [
              { column: "runAt", op: "IS NULL", value: null },
              { column: "runAt", op: "<=", value: input.now },
            ],
          },
          {
            or: [
              { column: "nextAttemptAt", op: "IS NULL", value: null },
              { column: "nextAttemptAt", op: "<=", value: input.now },
            ],
          },
          // A row another runner currently holds is not due. It stays `pending`
          // so a retry can find it once the lease lapses, so state alone cannot
          // answer this.
          {
            or: [
              { column: "lockedUntil", op: "IS NULL", value: null },
              { column: "lockedUntil", op: "<=", value: input.now },
            ],
          },
        ],
      },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: input.limit,
    });
  }

  /**
   * Claim one job by taking a lease inside a transaction.
   *
   * Returns the row if this runner won, else null (another runner holds it, it
   * is no longer due, or it vanished). The read-check-write runs in ONE
   * transaction under a `forUpdate` row lock — a no-op on SQLite, whose
   * transactions already serialize writers — so a concurrent claim cannot slip
   * between the read and the lease write.
   */
  async claim(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number
  ): Promise<JobRow | null> {
    const found = await this.claimForRun(id, runnerId, now, leaseMs);
    return found.kind === "claimed" ? found.job : null;
  }

  /**
   * {@link claim}, saying also when the claim finished a cancel instead, so
   * the runner can tell the job's failure alert that it ended.
   */
  async claimForRun(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number,
    /** The job's run, recorded as ended should the claim finish a cancel. */
    run?: JobRunEnd
  ): Promise<ClaimForRun> {
    return this.db.transaction(async (tx): Promise<ClaimForRun> => {
      const rows = await tx.select<JobRow>(JOBS, {
        where: { and: [{ column: "id", op: "=", value: id }] },
        limit: 1,
        forUpdate: true,
      });
      const row = rows[0];
      const none: ClaimForRun = { kind: "none" };
      if (!row) return none;
      if (row.state !== "pending") return none;
      if (!isDue(row, now)) return none;
      if (!isLeaseFree(row, now)) return none;
      // A person cancelled this job while an attempt was running, and that
      // runner stopped before it recorded the attempt, so its lease lapsed.
      // No further attempt may start: the cancel is finished here instead,
      // under the same lock that would otherwise have claimed it.
      if (row.cancelRequestedAt != null) {
        await tx.update(JOBS, cancelledRow(now), {
          and: [{ column: "id", op: "=", value: id }],
        });
        // The job ends here: its row, under the same lock, with the attempts
        // it had.
        await recordJobRunIn(tx, run, "cancelled", row.attemptCount);
        return { kind: "cancelled", job: row };
      }

      const lockedUntil = new Date(now.getTime() + leaseMs);
      await tx.update(
        JOBS,
        { locked_by: runnerId, locked_until: lockedUntil, updated_at: now },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      // Reflect the lease just taken onto the returned row so `finalize` can
      // fence on ownership: `lockedBy` now identifies this runner.
      return {
        kind: "claimed",
        job: { ...row, lockedBy: runnerId, lockedUntil },
      };
    });
  }

  /**
   * The last write before a handler runs: extend this runner's lease, but
   * only while no person has cancelled the job. `held`: run it. `cancelled`:
   * a cancel landed after the claim, so the handler must not start (see
   * {@link cancelBeforeStart}). `lost`: another runner holds the job now.
   *
   * Unlike {@link renewLease}, which keeps a running attempt's lease while a
   * cancel waits for it, this refuses on the cancel mark: nothing has started
   * yet, so nothing is left to finish.
   */
  async confirmStart(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number
  ): Promise<StartConfirmation> {
    const renewed = await this.db.updateCount(
      JOBS,
      { locked_until: new Date(now.getTime() + leaseMs), updated_at: now },
      {
        and: [
          { column: "id", op: "=", value: id },
          { column: "lockedBy", op: "=", value: runnerId },
          { column: "cancelRequestedAt", op: "IS NULL", value: null },
        ],
      }
    );
    if (renewed > 0) return "held";
    const [row] = await this.db.select<{
      lockedBy: string | null;
      cancelRequestedAt: Date | null;
    }>(JOBS, {
      columns: ["lockedBy", "cancelRequestedAt"],
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
    });
    return row !== undefined &&
      row.lockedBy === runnerId &&
      row.cancelRequestedAt != null
      ? "cancelled"
      : "lost";
  }

  /**
   * End a job as `cancelled` whose cancel landed after this runner claimed it
   * and before its handler started: the attempt never ran, so the count goes
   * back to `attemptCount`, the count before this attempt was charged, and
   * the last error stays the one before it. Fenced to this runner's lease.
   */
  async cancelBeforeStart(input: {
    id: string;
    runnerId: string;
    attemptCount: number;
    now: Date;
    /** The job's run: given, its row is written in the cancel's transaction. */
    run?: JobRunEnd;
  }): Promise<boolean> {
    const { run } = input;
    if (run !== undefined) {
      return this.db.transaction(async tx => {
        const ended = await new JobsRepository(
          jobsDatabaseIn(tx)
        ).cancelBeforeStart({ ...input, run: undefined });
        if (ended) {
          await recordJobRunIn(tx, run, "cancelled", input.attemptCount);
        }
        return ended;
      });
    }
    const affected = await this.db.updateCount(
      JOBS,
      { ...cancelledRow(input.now), attempt_count: input.attemptCount },
      {
        and: [
          { column: "id", op: "=", value: input.id },
          { column: "lockedBy", op: "=", value: input.runnerId },
        ],
      }
    );
    return affected > 0;
  }

  /**
   * Extend this runner's lease while its handler is still working.
   *
   * Without renewal the lease is a wall-clock guess about how long a handler
   * takes, and a handler that outruns it is reclaimed and run a second time
   * CONCURRENTLY — the fence then refuses the first runner's write but cannot
   * undo whatever it already did outside the database.
   *
   * Fenced on `locked_by` like every other write here, so a runner whose lease
   * has already been taken cannot extend a lease it no longer holds. `false`
   * says exactly that, and the runner uses it to stop renewing.
   */
  async renewLease(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number
  ): Promise<boolean> {
    const affected = await this.db.updateCount(
      JOBS,
      { locked_until: new Date(now.getTime() + leaseMs), updated_at: now },
      {
        and: [
          { column: "id", op: "=", value: id },
          { column: "lockedBy", op: "=", value: runnerId },
        ],
      }
    );
    return affected > 0;
  }

  /**
   * Remove a pending job no runner holds, for work that got done another way
   * before a run reached it. Whether it was removed: a job a runner holds is
   * left to finish, so its outcome is still recorded, and a job that ran
   * already is no longer pending.
   */
  async withdrawUnclaimed(id: string): Promise<boolean> {
    // With the run row of a job that ran before (an attempt that changed
    // something, then waited for a retry), in the same transaction.
    return this.db.transaction(async tx => {
      const removed = await tx.delete(JOBS, {
        and: [
          { column: "id", op: "=", value: id },
          { column: "state", op: "=", value: "pending" },
          { column: "lockedBy", op: "IS NULL", value: null },
        ],
      });
      if (removed > 0) await endSetAsideJobIn(tx, id, "cancelled");
      return removed > 0;
    });
  }

  /**
   * {@link withdrawUnclaimed} for the jobs holding any of `keys` as their
   * dedupe key: work queued under known keys that got done another way. How
   * many were removed; one a runner holds, or one already finished (which no
   * longer holds its key), is left.
   */
  async withdrawUnclaimedByDedupeKeys(
    keys: readonly string[]
  ): Promise<number> {
    if (keys.length === 0) return 0;
    const unclaimed = [
      { column: "dedupeKey", op: "IN" as const, value: [...keys] },
      { column: "state", op: "=" as const, value: "pending" },
      { column: "lockedBy", op: "IS NULL" as const, value: null },
    ];
    // The jobs removed are read first, under the same conditions, so each
    // one's run row (where an earlier attempt kept one) is written with the
    // delete, in its transaction.
    return this.db.transaction(async tx => {
      const rows = await tx.select<{ id: string; attemptCount: number }>(JOBS, {
        columns: ["id", "attemptCount"],
        where: { and: unclaimed },
        forUpdate: true,
      });
      if (rows.length === 0) return 0;
      const removed = await tx.delete(JOBS, {
        and: [
          { column: "id", op: "IN", value: rows.map(row => row.id) },
          ...unclaimed,
        ],
      });
      // Only a job an attempt ran can have kept anything: one with none
      // charged is skipped, without a savepoint or a read of its own.
      for (const row of rows) {
        if (row.attemptCount > 0) {
          await endSetAsideJobIn(tx, row.id, "cancelled");
        }
      }
      return removed;
    });
  }

  /**
   * Whether a job is still pending with no runner holding it: the state
   * {@link withdrawUnclaimed} removes. One a runner holds or has finished, or
   * that is gone, is not.
   */
  async isUnclaimed(id: string): Promise<boolean> {
    const rows = await this.db.select<{ id: string }>(JOBS, {
      columns: ["id"],
      where: {
        and: [
          { column: "id", op: "=", value: id },
          { column: "state", op: "=", value: "pending" },
          { column: "lockedBy", op: "IS NULL", value: null },
        ],
      },
      limit: 1,
    });
    return rows.length > 0;
  }

  /**
   * Remove terminal rows older than `before`, at most `limit` of them.
   *
   * A queue without this grows forever: every completed and every permanently
   * failed execution keeps its input and its error, and a recurring workload
   * writes one row per run. Bounded per call so a sweep cannot become a long
   * delete that outlives the pass it runs in.
   *
   * Only `done`, `failed` and `cancelled` rows are eligible: a cancelled job
   * is kept on the same window as a finished one. A `pending` row is
   * outstanding work and a `running` one is somebody's in flight.
   */
  async pruneTerminal(before: Date, limit: number): Promise<number> {
    // What makes a row prunable, stated once and asked twice: by the read
    // that picks the batch, and again by the delete. Between the two a person
    // may retry a failed job in the batch, and it is outstanding work again;
    // the delete asking only for the ids would remove it.
    const prunable = [
      {
        column: "state",
        op: "IN" as const,
        value: ["done", "failed", "cancelled"] satisfies JobState[],
      },
      { column: "updatedAt", op: "<" as const, value: before },
    ];
    const rows = await this.db.select<{ id: string }>(JOBS, {
      columns: ["id"],
      where: { and: prunable },
      orderBy: [{ column: "updatedAt", direction: "asc" }],
      limit,
    });
    if (rows.length === 0) return 0;
    return this.db.delete(JOBS, {
      and: [
        { column: "id", op: "IN", value: rows.map(r => r.id) },
        ...prunable,
      ],
    });
  }

  /**
   * Record what an attempt did, ONLY if this runner still holds the lease.
   *
   * Returns false when the lease had been handed to someone else — a slow
   * runner whose lease expired must not write its stale outcome across its
   * successor's work. The fence is the `locked_by` term in the where clause,
   * so it is the database that refuses, not a check this code performs first.
   *
   * {@link finalizeOutcome} answers what was recorded; this answers only
   * whether anything was.
   */
  async finalize(input: FinalizeInput): Promise<boolean> {
    return (await this.finalizeOutcome(input)) !== null;
  }

  /**
   * Record what an attempt did, fenced as {@link finalize} is, and answer
   * what was recorded, or `null` when the lease had passed to another runner.
   *
   * A person may have cancelled the job while this attempt ran (its cancel
   * mark is set). A success is still recorded as `done`: the work happened.
   * A failure, retryable or not, ends the job as `cancelled` instead: no
   * further attempt starts, and a job a person cancelled is not reported as
   * failed. The failure's write is made only while no mark is set, and the
   * cancelled one only while it is, so a mark set at any moment before the
   * write is honoured, and both writes stay fenced to this runner's lease.
   */
  async finalizeOutcome(input: FinalizeInput): Promise<RecordedOutcome | null> {
    const { run } = input;
    if (run !== undefined) {
      // The same write on the transaction's connection, with the job's run
      // recorded beside what it recorded: a fence that refused records
      // nothing.
      return this.db.transaction(async tx => {
        const recorded = await new JobsRepository(
          jobsDatabaseIn(tx)
        ).finalizeOutcome({ ...input, run: undefined });
        if (recorded !== null) {
          await recordJobRunIn(
            tx,
            run,
            recorded,
            recorded === "cancelled"
              ? (input.attemptCountIfCancelled ?? run.attempts)
              : run.attempts
          );
        }
        return recorded;
      });
    }
    const fence = [
      { column: "id", op: "=" as const, value: input.id },
      { column: "lockedBy", op: "=" as const, value: input.runnerId },
    ];
    if (input.outcome === "done") {
      const done = await this.recordAttempt(input, fence);
      return done ? "done" : null;
    }
    const recorded = await this.recordAttempt(input, [
      ...fence,
      { column: "cancelRequestedAt", op: "IS NULL" as const, value: null },
    ]);
    if (recorded) return input.outcome;
    const cancelled = await this.db.updateCount(
      JOBS,
      {
        ...cancelledRow(input.now),
        last_error: input.lastError,
        ...(input.attemptCountIfCancelled === undefined
          ? {}
          : { attempt_count: input.attemptCountIfCancelled }),
      },
      {
        and: [
          ...fence,
          {
            column: "cancelRequestedAt",
            op: "IS NOT NULL" as const,
            value: null,
          },
        ],
      }
    );
    return cancelled > 0 ? "cancelled" : null;
  }

  /** The attempt's own outcome, written only where `where` matches. */
  private async recordAttempt(
    input: FinalizeInput,
    where: NonNullable<WhereClause["and"]>
  ): Promise<boolean> {
    const data: Record<string, unknown> =
      input.outcome === "retry" || input.outcome === "stuck"
        ? {
            state: "pending" satisfies JobState,
            next_attempt_at: input.nextAttemptAt,
            last_error: input.lastError,
            // The lease is dropped so the next attempt is claimable.
            locked_by: null,
            locked_until: null,
            updated_at: input.now,
            ...failureMarks(input),
            // A Stuck job keeps its dedupe key (nothing here touches it), so
            // the next pass's sweep finds it queued and adds no second copy.
            ...(input.outcome === "stuck"
              ? { stuck_since: input.stuckSince ?? input.now }
              : {}),
          }
        : {
            state: (input.outcome === "done"
              ? "done"
              : "failed") satisfies JobState,
            next_attempt_at: null,
            last_error: input.lastError,
            locked_by: null,
            locked_until: null,
            // Release the dedupe key. It exists to stop a SECOND copy of work
            // that is still outstanding; once this row is terminal there is no
            // outstanding work, and holding the key would report the next
            // request for the same logical job as a duplicate of one that has
            // already been and gone. Recurring work with a stable key — "apply
            // release r1", a nightly sweep — would be enqueued exactly once
            // ever.
            dedupe_key: null,
            // A failure keeps the key it released, for a person's Retry to
            // give back; a success has nothing to retry.
            released_dedupe_key:
              input.outcome === "failed" ? (input.dedupeKey ?? null) : null,
            // A success after a person's cancel is recorded as a success, and
            // the cancel it outlived is over: no mark stays behind.
            cancel_requested_at: null,
            updated_at: input.now,
            // A success ends a Stuck job's marks with it; a failure for good
            // keeps its fingerprint and whatever was reported.
            ...(input.outcome === "done"
              ? {
                  error_fingerprint: null,
                  stuck_since: null,
                  alerted_fingerprint: null,
                  alerted_at: null,
                }
              : failureMarks(input)),
          };

    // The write always moves `locked_by` (to null), so on MySQL — which counts
    // CHANGED rows rather than matched ones — a matched row is always a counted
    // row. `updateCount`'s own docblock requires exactly that of a caller using
    // it as a compare-and-set.
    const affected = await this.db.updateCount(JOBS, data, { and: where });
    return affected > 0;
  }

  /**
   * Increment the attempt counter, ONLY while this runner holds the lease.
   *
   * Fenced for the same reason `finalize` is. A runner that pauses between
   * claiming and this write can have its lease expire and be reclaimed; the
   * successor then advances the count, and an unfenced write from the stale
   * runner would put it back — so a job that has been attempted three times
   * reports two, and outlives the budget meant to stop it.
   */
  async markAttempt(
    id: string,
    runnerId: string,
    attemptCount: number,
    now: Date
  ): Promise<boolean> {
    const affected = await this.db.updateCount(
      JOBS,
      { attempt_count: attemptCount, updated_at: now },
      {
        and: [
          { column: "id", op: "=", value: id },
          { column: "lockedBy", op: "=", value: runnerId },
        ],
      }
    );
    // `false` says the lease is no longer ours: a successor holds the job, and
    // everything this runner does from here produces a result the fence will
    // refuse anyway. The caller stops rather than running the handler twice.
    return affected > 0;
  }

  /** One job, every column, or `null` when there is no such job. */
  async findById(id: string): Promise<JobRow | null> {
    const rows = await this.db.select<JobRow>(JOBS, {
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
    });
    return rows[0] ?? null;
  }

  /*
   * A person's Retry and Cancel (`job-person-actions`) write through the three
   * methods below. Each is ONE conditional update naming the state it moves
   * the job from, and answers whether it moved it: a runner claiming the job,
   * or another person acting on it, at the same moment either changes the row
   * first, and the write then matches nothing, or finds the row already
   * changed by it. Never both. Each moves `state` or the cancel mark, so on
   * MySQL, which counts changed rows, a matched row is a counted one.
   */

  /**
   * Queue a failed job again: the same row, waiting, with a fresh set of
   * attempts and due at once. Its id, input and run-as person are kept, since
   * the id is what a handler keys the work it did outside the database on.
   * The last error goes with the failure it described.
   *
   * It takes back the dedupe key it released when it failed, `dedupeKey` as
   * read from its `releasedDedupeKey`: the retried job is the same work, so a
   * second copy queued under the key stays a duplicate. Where another job
   * already holds that key outstanding, the unique index refuses the write
   * and nothing changes: `superseded`. `changed`: the job was no longer
   * failed when the write landed.
   */
  async requeueFailed(input: {
    id: string;
    dedupeKey: string | null;
    personActions: string;
    /** The person actions as read: the write lands only while they are. */
    readPersonActions: string | null;
    now: Date;
  }): Promise<"requeued" | "changed" | "superseded"> {
    let affected: number;
    try {
      affected = await this.db.updateCount(
        JOBS,
        {
          state: "pending" satisfies JobState,
          attempt_count: 0,
          next_attempt_at: null,
          last_error: null,
          locked_by: null,
          locked_until: null,
          cancel_requested_at: null,
          dedupe_key: input.dedupeKey,
          released_dedupe_key: null,
          // Fresh attempts leave nothing of an earlier Stuck spell behind (a
          // job whose type was unknown for a while, say): kept, the mark
          // would show the requeued job as Stuck, and the report record
          // would silence its next report.
          stuck_since: null,
          alerted_fingerprint: null,
          alerted_at: null,
          person_actions: input.personActions,
          updated_at: input.now,
        },
        {
          and: [
            { column: "id", op: "=", value: input.id },
            { column: "state", op: "=", value: "failed" },
            historyIs(input.readPersonActions),
          ],
        }
      );
    } catch (error) {
      // The one shape `isUniqueViolation` recognises in every dialect's
      // wrapping, as `enqueue` asks it. Only a write giving a key back can
      // meet one here.
      if (input.dedupeKey !== null && isUniqueViolation(error)) {
        return "superseded";
      }
      throw error;
    }
    return affected > 0 ? "requeued" : "changed";
  }

  /**
   * A person's "Retry now" of a Stuck job: due at once, and nothing on record
   * as reported, so a failure of that try is reported. The row, its attempts,
   * its key and its Stuck mark are kept: a success ends it as any success
   * does, and a failure leaves it Stuck, tried again on its slow schedule.
   * Written only while it is Stuck, not held by a runner, and its person
   * actions are as read; `false` means it changed in between.
   */
  async makeStuckDueNow(input: {
    id: string;
    personActions: string;
    readPersonActions: string | null;
    now: Date;
  }): Promise<boolean> {
    const affected = await this.db.updateCount(
      JOBS,
      {
        next_attempt_at: null,
        alerted_fingerprint: null,
        // The runner whose lease lapsed is no longer its owner: cleared in the
        // same write, so that runner's late finish matches nothing and cannot
        // put the hourly try back over the one the person asked for.
        locked_by: null,
        locked_until: null,
        person_actions: input.personActions,
        updated_at: input.now,
      },
      {
        and: [
          { column: "id", op: "=", value: input.id },
          { column: "state", op: "=", value: "pending" },
          { column: "stuckSince", op: "IS NOT NULL" },
          {
            or: [
              { column: "lockedUntil", op: "IS NULL" },
              { column: "lockedUntil", op: "<=", value: input.now },
            ],
          },
          historyIs(input.readPersonActions),
        ],
      }
    );
    return affected > 0;
  }

  /**
   * Take back the record of a Stuck job's report when the alert could not be
   * recorded, so the job's next failure is reported instead of passing as
   * already told. Only while that report is still the one on record: a newer
   * decision, or a person's Retry now that already cleared it, is left as it
   * is. When it was reported stays, as the job may have an older alert of its
   * own that its success should still close.
   */
  async forgetReport(input: {
    id: string;
    fingerprint: string;
  }): Promise<void> {
    await this.db.updateCount(
      JOBS,
      { alerted_fingerprint: null },
      {
        and: [
          { column: "id", op: "=", value: input.id },
          {
            column: "alertedFingerprint",
            op: "=",
            value: input.fingerprint,
          },
        ],
      }
    );
  }

  /**
   * End a job no attempt is running as `cancelled`: a failed one, or a waiting
   * or retrying one whose lease is free. A runner claims under a row lock, so
   * a pending job's cancel and its claim are serialized: whichever writes
   * first wins, and the other finds the row changed.
   */
  async cancelNotRunning(input: {
    id: string;
    from: "pending" | "failed";
    /** The history to write: the read one, for a cancel already requested. */
    personActions: string | null;
    /** The person actions as read: the write lands only while they are. */
    readPersonActions: string | null;
    now: Date;
  }): Promise<boolean> {
    // With the run row of a job that ran before (an attempt that changed
    // something, then waited for a retry), in the same transaction.
    return this.db.transaction(async tx => {
      const affected = await tx.updateCount(
        JOBS,
        { ...cancelledRow(input.now), person_actions: input.personActions },
        {
          and: [
            { column: "id", op: "=", value: input.id },
            { column: "state", op: "=", value: input.from },
            historyIs(input.readPersonActions),
            ...(input.from === "pending"
              ? [
                  {
                    or: [
                      { column: "lockedUntil", op: "IS NULL" as const },
                      {
                        column: "lockedUntil",
                        op: "<=" as const,
                        value: input.now,
                      },
                    ],
                  },
                ]
              : []),
          ],
        }
      );
      if (affected > 0) await endSetAsideJobIn(tx, input.id, "cancelled");
      return affected > 0;
    });
  }

  /**
   * Mark a running job cancelled, for the runner holding it to read when it
   * records the attempt (`finalizeOutcome`). Written only while `runnerId`
   * still holds a live lease and no mark is set, so an attempt that was
   * recorded, or a lease that lapsed, in between is seen by the caller as a
   * write that matched nothing.
   */
  async requestCancel(input: {
    id: string;
    runnerId: string;
    personActions: string;
    /** The person actions as read: the write lands only while they are. */
    readPersonActions: string | null;
    now: Date;
  }): Promise<boolean> {
    const affected = await this.db.updateCount(
      JOBS,
      {
        cancel_requested_at: input.now,
        person_actions: input.personActions,
        updated_at: input.now,
      },
      {
        and: [
          { column: "id", op: "=", value: input.id },
          { column: "state", op: "=", value: "pending" },
          { column: "lockedBy", op: "=", value: input.runnerId },
          { column: "lockedUntil", op: ">", value: input.now },
          { column: "cancelRequestedAt", op: "IS NULL", value: null },
          historyIs(input.readPersonActions),
        ],
      }
    );
    return affected > 0;
  }
}

/**
 * The person actions still as `read`: each person-action write replaces the
 * whole list it read, so it lands only while nobody (another person's action,
 * or an erasure of a deleted person) has rewritten the list since. A write
 * that finds it changed matches nothing, and the caller reads it again.
 */
function historyIs(read: string | null): WhereCondition {
  return read === null
    ? { column: "personActions", op: "IS NULL" }
    : { column: "personActions", op: "=", value: read };
}

/**
 * The marks a failed attempt writes: its fingerprint, and the record of its
 * report when it is reported. Each only when given, so a write that knows
 * neither leaves the row's as they were.
 */
function failureMarks(input: FinalizeInput): Record<string, unknown> {
  return {
    ...(input.errorFingerprint === undefined
      ? {}
      : { error_fingerprint: input.errorFingerprint }),
    ...(input.alerted === undefined
      ? {}
      : {
          alerted_fingerprint: input.alerted.fingerprint,
          alerted_at: input.alerted.at,
        }),
  };
}

/**
 * Whether a pending row is ready to run.
 *
 * `runAt` is the schedule and `nextAttemptAt` is the retry; a row is due when
 * neither is set in the future. Shared by `findDue` and `claim` so a job
 * cannot be listed as due by one and refused as not-due by the other — the
 * divergence that makes a queue appear to stall with work visibly waiting in
 * it.
 */
function isDue(row: JobRow, now: Date): boolean {
  const ms = now.getTime();
  if (row.runAt != null && row.runAt.getTime() > ms) return false;
  if (row.nextAttemptAt != null && row.nextAttemptAt.getTime() > ms) {
    return false;
  }
  return true;
}

/**
 * Whether nobody currently holds this row.
 *
 * Shared by `findDue` and `claim` for the same reason `isDue` is: two spellings
 * of "is it free" lets one report a job as available that the other then
 * refuses, which presents as a queue that stalls with work visibly waiting.
 */
function isLeaseFree(row: JobRow, now: Date): boolean {
  return row.lockedUntil == null || row.lockedUntil.getTime() <= now.getTime();
}
