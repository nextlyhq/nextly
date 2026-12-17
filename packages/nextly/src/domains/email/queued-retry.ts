/**
 * Retrying a queued email now, as a person who may manage email deliveries.
 *
 * A retry asks for the next attempt now, while the email's message is still
 * held:
 *
 * - **Waiting or retrying**: its pending job is made due now, unless a
 *   runner has already claimed it, in which case its attempt is about to go
 *   to the provider and the retry is refused as one made while sending.
 * - **Failed**, its message still held: it waits again, with a new job due
 *   now, and so with the attempts a new email has. Its last failure stays on
 *   the row until the next attempt replaces it, so it reads as retrying.
 * - **Sending**: refused while a runner holds its job's lease: the attempt
 *   with the provider decides the outcome, and a second one could send the
 *   message twice. Once that lease has lapsed (its runner stopped), the job
 *   is made due now, as the job queue would take it over.
 * - **Sent, cancelled, or its message cleared** (sent, erased or pruned):
 *   refused, saying why. Nothing is left to send.
 * - **Held** (kept unsent by a site on a copied or unconfirmed database):
 *   refused. A retry would make it ordinary waiting work, which a site that
 *   is not held, such as production on a shared database, would then send;
 *   a held email is released only by adopting the site.
 *
 * Each attempt renders a template-sent email from the template as it is
 * saved at that moment (`sendWithTemplate`), so a retry after the template
 * is fixed sends the fixed one; only the copies it was queued with are kept.
 *
 * The plugin that queued a failed email is told it is `retrying`, with who
 * retried it, in the retry's own transaction, so its record cannot fall
 * behind the email's state (`queued-send-changes`). The attempts that follow
 * count from 1 again.
 *
 * Everything is decided and written in one transaction, under the row's
 * lock on PostgreSQL and MySQL, as a cancel is (`queued-cancel`).
 *
 * @module domains/email/queued-retry
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { and, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";

import { loadedDialect } from "../../database/dialect-tables";
import { NextlyError } from "../../errors";
import { rowLockStrength } from "../../shared/lib/row-lock";
import { runAdapterTransaction } from "../../shared/lib/run-adapter-transaction";
import { HELD_STATE } from "../environments/held/gate";
import { enqueueInTransaction } from "../jobs/jobs-repository";

import { QUEUED_EMAIL_JOB } from "./queued-email-job";
import {
  changesObserved,
  notifyQueuedEmailChange,
} from "./queued-send-changes";
import { attemptsOn, type QueueDialect } from "./queued-send-read";

/** The row a retry decides on. */
interface RetryRow {
  id: string;
  scope: string;
  state: string;
  jobId: string | null;
  held: boolean | number;
}

/** The Drizzle surface a retry needs, on the retry's own transaction. */
interface RetryDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): PromiseLike<unknown[]> & {
          for?(strength: string): PromiseLike<unknown[]>;
        };
      };
    };
  };
  update(table: unknown): {
    set(values: Record<string, unknown>): {
      where(condition: unknown): PromiseLike<unknown>;
    };
  };
}

/** Refused: the email cannot be retried, and why, with no address in it. */
function refused(message: string, id: string, state: string): NextlyError {
  return NextlyError.conflict({
    message,
    logContext: { queuedId: id, state },
  });
}

/**
 * What a retry did: the email's id, the state it stands in, and the state it
 * was retried from, which says what changed (`waiting` or `sending`: its
 * job's next attempt; `failed`: its state and job).
 */
export interface QueuedEmailRetried {
  id: string;
  state: "waiting" | "sending";
  from: "waiting" | "sending" | "failed";
  /** What the retry changed, by name: its activity entry's fields. */
  changedFields: string[];
}

/**
 * Retry queued email `id` now, as the module describes.
 *
 * @throws {NextlyError} `NOT_FOUND` for no such email; `CONFLICT` for one
 *   being sent now, sent, cancelled, held, or whose message was cleared.
 */
export async function retryQueuedEmailAsPerson(
  adapter: DrizzleAdapter,
  id: string,
  by: { userId: string | null } = { userId: null },
  now: Date = new Date()
): Promise<QueuedEmailRetried> {
  const dialect: QueueDialect = adapter.getCapabilities().dialect;
  const { emailQueue: queue, nextlyJobs: jobs } = loadedDialect(dialect).tables;
  return runAdapterTransaction<QueuedEmailRetried, TransactionContext>(
    run => adapter.transaction(ctx => run(ctx)),
    async tx => {
      const db = tx.getDrizzle<RetryDb>();
      const read = db
        .select({
          id: queue.id,
          scope: queue.scope,
          state: queue.state,
          jobId: queue.jobId,
          // Whether a message is held, never the message.
          held: isNotNull(queue.message),
        })
        .from(queue)
        .where(eq(queue.id, id))
        .limit(1);
      const strength = rowLockStrength({ dialect }, "exclusive");
      const [row] = (await (strength !== null && read.for
        ? read.for(strength)
        : read)) as RetryRow[];
      if (!row) throw NextlyError.notFound({ logContext: { queuedId: id } });
      const from = retryableFrom(row);
      // A failed email's plugin is told it is retrying, with the attempts
      // made so far, read now: the job they are counted on may restart below.
      const telling = from === "failed" && changesObserved(row.scope);
      const attemptsSoFar =
        telling && row.jobId !== null
          ? ((await attemptsOn(tx, dialect, [row.jobId])).get(row.jobId) ?? 0)
          : 0;
      const tell = async (): Promise<void> => {
        if (!telling) return;
        await notifyQueuedEmailChange(tx, row.scope, {
          queuedId: row.id,
          attempt: attemptsSoFar,
          at: now,
          state: "retrying",
          retry: { by: "person", userId: by.userId },
        });
      };
      // Its own job, made due now, whatever state it is in: a failed email's
      // job is still pending when its runner stopped before finishing it,
      // and a second job beside it could send the message twice.
      if (
        row.jobId !== null &&
        (await bringForward(db, jobs, row.jobId, now, {
          strength,
          fresh: from === "failed",
        }))
      ) {
        if (from !== "failed") {
          return {
            id: row.id,
            state: from,
            from,
            changedFields: ["nextAttemptAt"],
          };
        }
        await db
          .update(queue)
          .set({ state: "waiting", settledAt: null, updatedAt: now.getTime() })
          .where(eq(queue.id, row.id));
        await tell();
        return {
          id: row.id,
          state: "waiting",
          from,
          changedFields: ["state", "nextAttemptAt"],
        };
      }
      if (
        from === "sending" ||
        (row.jobId !== null && (await jobHeld(db, jobs, row.jobId, now)))
      ) {
        throw refused(
          "This email is being sent now. Retry it once this attempt ends.",
          row.id,
          "sending"
        );
      }

      // Failed with its job finished, or waiting on a job that is gone: a
      // new job, due now. The old one can no longer run.
      const { id: jobId } = await enqueueInTransaction(tx, {
        slug: QUEUED_EMAIL_JOB,
        input: { queuedId: row.id },
        runAt: null,
        runAsUserId: null,
        now,
      });
      await db
        .update(queue)
        .set({
          state: "waiting",
          jobId,
          settledAt: null,
          updatedAt: now.getTime(),
        })
        .where(eq(queue.id, row.id));
      await tell();
      return {
        id: row.id,
        state: "waiting",
        from,
        changedFields: ["state", "jobId"],
      };
    }
  );
}

/**
 * The state a retry starts from, or the refusal of one that cannot be
 * retried: sent or cancelled, held, or with its message cleared. Decided
 * before anything is written, so a refused retry changes nothing.
 */
function retryableFrom(row: RetryRow): QueuedEmailRetried["from"] {
  if (row.state === "sent" || row.state === "cancelled") {
    throw refused(
      "This email has already been sent or cancelled.",
      row.id,
      row.state
    );
  }
  if (row.state === HELD_STATE) {
    throw refused(
      "This email is held, so it can't be tried again.",
      row.id,
      row.state
    );
  }
  if (!row.held) {
    throw refused(
      "This email's message has been cleared, so it can't be sent again.",
      row.id,
      row.state
    );
  }
  return row.state as QueuedEmailRetried["from"];
}

/**
 * Make pending job `jobId` due now, scheduled from now, unless a runner holds
 * its lease: that attempt is with the provider, or about to reach it. A lease
 * ending now is free, as the job queue reads it. Answers whether it was made
 * due.
 *
 * The job is read under its row lock on PostgreSQL and MySQL, so no runner
 * claims it between the read and the write; SQLite runs one transaction at a
 * time. `fresh` restarts its attempts, for a failed email retried with the
 * job its stopped runner left pending.
 */
async function bringForward(
  db: RetryDb,
  jobs: ReturnType<typeof loadedDialect>["tables"]["nextlyJobs"],
  jobId: string,
  now: Date,
  options: { strength: string | null; fresh: boolean }
): Promise<boolean> {
  const claimable = and(
    eq(jobs.id, jobId),
    eq(jobs.state, "pending"),
    or(isNull(jobs.lockedUntil), lte(jobs.lockedUntil, now))
  );
  const read = db.select({ id: jobs.id }).from(jobs).where(claimable).limit(1);
  const [job] = (await (options.strength !== null && read.for
    ? read.for(options.strength)
    : read)) as Array<{ id: string }>;
  if (!job) return false;
  await db
    .update(jobs)
    .set({
      // Due from the retry, not from when it was queued: an email waiting
      // since long ago, retried now, is not late at once by the queue's rule.
      runAt: now,
      nextAttemptAt: null,
      ...(options.fresh ? { attemptCount: 0 } : {}),
      updatedAt: now,
    })
    .where(claimable);
  return true;
}

/** Whether job `id` is held by a runner now: pending, under a live lease. */
async function jobHeld(
  db: RetryDb,
  jobs: ReturnType<typeof loadedDialect>["tables"]["nextlyJobs"],
  id: string,
  now: Date
): Promise<boolean> {
  const [held] = (await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.id, id),
        eq(jobs.state, "pending"),
        isNotNull(jobs.lockedBy),
        gt(jobs.lockedUntil, now)
      )
    )
    .limit(1)) as Array<{ id: string }>;
  return held !== undefined;
}
