/**
 * One drain pass over the job table.
 *
 * Pure orchestration over injected dependencies: it decides, the repository
 * stores, the registry supplies the code. Assembling those is `jobs-runner`'s
 * job, so that both triggers assemble them identically.
 *
 * ## What the wall-clock budget bounds, and what it does not
 *
 * `maxDurationMs` is checked before each CLAIM, so it bounds how many jobs a
 * pass starts. It cannot bound how long one already-running handler takes:
 * nothing here can interrupt a promise mid-flight, and a cancellation that the
 * handler does not cooperate with would abandon whatever it had half-done
 * outside the database — worse than being late.
 *
 * So a single handler CAN overrun the budget. Two things bound that instead:
 * `leaseMs`, which the handler's runner renews only while it is alive, and the
 * handler itself being written to fit a tick. Saying the budget bounds the pass
 * would be the more comfortable claim and the false one.
 *
 * ## The pass is bounded, deliberately
 *
 * A drain runs behind a serverless cron tick as often as it runs on a long-
 * lived process, and a platform kills a tick at a fixed limit. So the pass
 * returns on its own before that: the rows it did not reach are durable and the
 * next tick continues from them. This is the same shape the webhook drain
 * already uses, and the reason it can be triggered the same three ways.
 *
 * ## A long job leaves room for the others
 *
 * A job that goes on for as long as its pass lets it (`sharesPass`) would
 * otherwise take every pass whole for as long as its work lasts. While another
 * job is due after it, it is given at most the first half of the pass, and one
 * whose turn comes later waits until the others ran. What the pass has left
 * then is theirs: the rows due are read again, the rest of its work among them.
 *
 * ## The contract is AT-LEAST-ONCE, and saying otherwise would be a lie
 *
 * The lease makes two runners unable to claim one job AT THE SAME INSTANT, and
 * the fence makes a runner that lost its lease unable to record an outcome over
 * its successor's. Neither stops a handler that OUTLIVES its lease: while it is
 * still running, the lease expires, another pass reclaims the row, and the same
 * handler runs again concurrently. The fence then refuses the first runner's
 * write — but it cannot undo anything that runner already did outside the
 * database.
 *
 * The lease is now RENEWED while a handler runs, so it tracks the work rather
 * than predicting it, and the ordinary long-handler case no longer expires.
 * That narrows the window; it does not close it. A process that stalls, is
 * paused, or loses its connection stops renewing while its side effects may
 * still be in flight.
 *
 * So: **handlers must be idempotent**. This is the same contract SQS, BullMQ
 * and pg-boss give, for the same reason — exactly-once across a process
 * boundary and an external side effect is not something a queue can offer.
 *
 * `leaseMs` is not the lever it looks like. Renewal already covers work that
 * merely takes a long time, so raising it buys tolerance for a runner that
 * STOPS renewing, which is worth doing where an event loop pause or a slow
 * database can plausibly outlast the default: the renewal timer cannot fire
 * during a stall either. The built-in `/admin/api/jobs/run` route takes the
 * default and offers no configuration; a caller of `runJobsPass` sets it.
 *
 * The lever a HANDLER has is `jobId`, handed to it on every attempt so it can
 * key whatever it does outside this database on something that does not change
 * when the job runs again.
 *
 * What IS guaranteed: a job's outcome is recorded once, by whoever holds the
 * lease when it finishes.
 *
 * ## Every outcome is recorded
 *
 * There is no branch here that leaves a claimed row untouched. A row that is
 * passed over silently is passed over on EVERY pass, forever — and a queue that
 * never drains is indistinguishable from an empty one. That is why an
 * unregistered slug is recorded as a failure rather than skipped.
 *
 * @module domains/jobs/run-jobs
 */

import { container } from "../../di/container";
import type { Logger } from "../../services/shared";
import { failureCode } from "../audit/failure-code";
import {
  runInSystemRun,
  setAsideSystemRun,
  type SystemRun,
  type SystemRunTarget,
} from "../audit/system-run";

import { keepTryingAt, nextAttempt } from "./job-backoff";
import { createJobContentApi } from "./job-content-api";
import {
  jobFailureAlerts,
  type FailedJob,
  type FailedJobItem,
  type JobFailureAlerts,
} from "./job-failed-notice";
import { wasRetried } from "./job-person-action-record";
import {
  retryPolicyOf,
  type JobRegistry,
  type ResolvedJobRetryPolicy,
} from "./job-registry";
import { openJobRun, type JobRunEnd } from "./job-run-row";
import { jobErrorFingerprint, shouldReportStuck } from "./job-stuck";
import type {
  ClaimForRun,
  FinalizeInput,
  JobRow,
  RecordedOutcome,
  StartConfirmation,
} from "./jobs-repository";
import { isUnrecoverableJobError } from "./unrecoverable-job-error";
import { resolveRunAs, type RunAsDeps } from "../../shared/lib/resolve-run-as";

/** Rows claimed and finalized per pass when the caller does not say. */
export const DEFAULT_BATCH_SIZE = 50;
/**
 * Wall-clock budget for one pass. Under a typical serverless limit with room
 * for the final write to commit.
 */
export const DEFAULT_MAX_DURATION_MS = 25_000;
/** How long a claim is held before another runner may take the job over. */
export const DEFAULT_LEASE_MS = 30_000;

/** The store surface a pass needs. `JobsRepository` satisfies it. */
export interface JobsStore {
  findDue(input: { now: Date; limit: number }): Promise<JobRow[]>;
  /**
   * Claim a due job, or finish its cancel instead when a person cancelled it
   * while an attempt ran and that runner stopped (its lease lapsed).
   */
  claimForRun(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number,
    /** The job's run, its row written by the claim should it end the job. */
    run?: JobRunEnd
  ): Promise<ClaimForRun>;
  /** `false` means the lease was lost; the caller must not run the handler. */
  markAttempt(
    id: string,
    runnerId: string,
    attemptCount: number,
    now: Date
  ): Promise<boolean>;
  /**
   * Record the attempt, fenced to this runner's lease: what was recorded, or
   * `null` when the lease had passed on. A failure of a job a person
   * cancelled while it ran is recorded as `cancelled`.
   */
  finalizeOutcome(input: FinalizeInput): Promise<RecordedOutcome | null>;
  renewLease(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number
  ): Promise<boolean>;
  /**
   * The last write before the handler: the lease, extended only while no
   * person has cancelled the job. `cancelled` means the handler must not run.
   */
  confirmStart(
    id: string,
    runnerId: string,
    now: Date,
    leaseMs: number
  ): Promise<StartConfirmation>;
  /**
   * End as `cancelled` a job cancelled after the claim and before its handler
   * ran, its attempt count put back to `attemptCount`. Fenced to the lease.
   */
  cancelBeforeStart(input: {
    id: string;
    runnerId: string;
    attemptCount: number;
    now: Date;
    run?: JobRunEnd;
  }): Promise<boolean>;
  /**
   * Take back the record of a Stuck job's report the alert could not record
   * (`JobsRepository.forgetReport`), so its next failure is reported. A store
   * without it keeps the record.
   */
  forgetReport?(input: { id: string; fingerprint: string }): Promise<void>;
}

export interface RunJobsDeps {
  store: JobsStore;
  registry: JobRegistry;
  runAs: RunAsDeps;
  now?: () => Date;
  runnerId?: string;
  batchSize?: number;
  maxDurationMs?: number;
  leaseMs?: number;
  /**
   * How often to extend the lease while a handler runs. Defaults to a third of
   * the lease, so two renewals may be missed before it lapses.
   */
  renewIntervalMs?: number;
  /**
   * The Direct API the bound content client wraps.
   *
   * Injected rather than imported so a pass can be driven without booting a
   * runtime; `runJobsPass` supplies the real one.
   */
  contentApi: Parameters<typeof createJobContentApi>[1];
  random?: () => number;
  /**
   * Told of a job that failed for good and of one that finished, after the
   * write recording it landed: the failure alert's writer and closer.
   * Defaults to the installed notices service's.
   */
  failureAlerts?: JobFailureAlerts;
  /**
   * Where each job's one activity row is written (`job-run-row`). A job that
   * is not a sweep runs as one run: its handler's writes are counted, not
   * recorded a row each, and the write that ends it records it. Absent, no
   * run is kept and the handler's writes are recorded as they are made.
   */
  runTarget?: SystemRunTarget;
}

export interface RunJobsResult {
  claimed: number;
  done: number;
  failed: number;
  /**
   * Jobs that will run again: an attempt failed and another is scheduled,
   * a Stuck job among them (one that keeps trying after its attempts ran
   * out, on a slow schedule).
   */
  retried: number;
  /**
   * Jobs this pass ended as `cancelled` because a person cancelled them: an
   * attempt that failed after the cancel, one the cancel stopped before its
   * handler started, or a claim that found a cancelled job's runner gone.
   */
  cancelled: number;
  /**
   * Attempts whose outcome was NOT recorded because the lease had been handed
   * to another runner before the write. Counted rather than ignored: a pass
   * reporting work it did not actually record would overstate what happened.
   */
  unrecorded: number;
}

/**
 * `runOne`'s answer when a person cancelled the job after the claim and before
 * its handler started: the handler did not run.
 */
const CANCELLED_BEFORE_START = Symbol("cancelled-before-start");

/**
 * `runOne`'s answer when the lease was lost before the handler ran.
 *
 * Distinct from any outcome, because there is nothing to record: the row
 * belongs to another runner and writing to it is exactly what the fence exists
 * to refuse.
 */
const LEASE_LOST = Symbol("lease-lost");

export async function runJobs(deps: RunJobsDeps): Promise<RunJobsResult> {
  const now = deps.now ?? (() => new Date());
  const runnerId = deps.runnerId ?? crypto.randomUUID();
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxDurationMs = deps.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
  const leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;

  const startedAt = now().getTime();
  // The whole pass shares ONE deadline, rather than each job receiving a fresh
  // budget when it starts. A per-job budget would be a promise the runner cannot
  // keep: the invocation dies at this instant whatever a later job was told, so
  // a job starting late genuinely has little time, and saying otherwise is how a
  // handler gets killed mid-write believing it had room. A job that shares the
  // pass is told an earlier one while others are due, never a later.
  const deadline = new Date(startedAt + maxDurationMs);
  const result: RunJobsResult = {
    claimed: 0,
    done: 0,
    failed: 0,
    retried: 0,
    cancelled: 0,
    unrecorded: 0,
  };

  const alerts = deps.failureAlerts ?? jobFailureAlerts(runnerLogger());
  const sharesPass = (job: JobRow) =>
    deps.registry.get(job.slug)?.sharesPass === true;
  // Checked before the claim, not after: claiming a row and then abandoning
  // it would leave a lease held by a runner that has already returned, and
  // the row would wait out the lease for no reason.
  const timeLeft = () => now().getTime() - startedAt < maxDurationMs;
  const half = new Date(startedAt + maxDurationMs / 2);

  let taken = 0;
  let again = true;
  while (again && timeLeft() && taken < batchSize) {
    again = false;
    const due = await deps.store.findDue({
      now: now(),
      limit: batchSize - taken,
    });
    const firstHalf = () => now().getTime() < half.getTime();
    for (const { job, capped } of inTurn(due, sharesPass, firstHalf)) {
      if (!timeLeft()) break;
      taken += 1;
      again ||= capped;
      await runCandidate(
        deps,
        job,
        { runnerId, now, deadline: capped ? half : deadline, leaseMs },
        alerts,
        result
      );
    }
  }

  return result;
}

/**
 * The due jobs in the order a pass takes them, oldest first, each asked for as
 * its turn comes. While another job is due after it, one that shares the pass
 * is `capped` to the pass's first half, and past that half it waits until the
 * others had their turn.
 */
function* inTurn(
  due: readonly JobRow[],
  sharesPass: (job: JobRow) => boolean,
  firstHalf: () => boolean
): Generator<{ job: JobRow; capped: boolean }> {
  const waiting: JobRow[] = [];
  let others = due.filter(job => !sharesPass(job)).length;
  for (const job of due) {
    if (!sharesPass(job)) {
      others -= 1;
      yield { job, capped: false };
    } else if (others === 0) {
      yield { job, capped: false };
    } else if (firstHalf()) {
      yield { job, capped: true };
    } else {
      waiting.push(job);
    }
  }
  for (const job of waiting) yield { job, capped: false };
}

/** What one pass hands each candidate it runs. */
interface PassContext {
  runnerId: string;
  now: () => Date;
  deadline: Date;
  leaseMs: number;
}

/**
 * Claim one candidate and see it through: run it and record what it did, or
 * finish the cancel the claim found, or leave it to whoever holds it. Counts
 * into `result`, and tells the failure alert what was recorded.
 */
async function runCandidate(
  deps: RunJobsDeps,
  candidate: JobRow,
  pass: PassContext,
  alerts: JobFailureAlerts,
  result: RunJobsResult
): Promise<void> {
  // The job's run, opened before the claim so a claim that finishes a cancel
  // records the job too. None for a sweep: it is the site's housekeeping,
  // asked every pass, and would drown the log.
  const run = await openRun(deps, candidate);
  try {
    await seeThrough(deps, candidate, pass, alerts, result, run);
  } catch (error) {
    // A write that would have ended the job failed, and its transaction went
    // back with the run's end in it: what this attempt changed is kept for
    // the attempt that ends the job. A run that did end is left as it is.
    await leaveRun(run);
    throw error;
  }
}

/** {@link runCandidate}'s claim, attempt and record, with the job's run. */
async function seeThrough(
  deps: RunJobsDeps,
  candidate: JobRow,
  pass: PassContext,
  alerts: JobFailureAlerts,
  result: RunJobsResult,
  run: SystemRun | undefined
): Promise<void> {
  const { runnerId, now } = pass;
  const found = await deps.store.claimForRun(
    candidate.id,
    runnerId,
    now(),
    pass.leaseMs,
    runEndOf(run, candidate.attemptCount).run
  );
  // The claim finished a cancel instead: the job ended, so a retried job's
  // failure alert is over too.
  if (found.kind === "cancelled") {
    result.cancelled += 1;
    await reportCancelled(alerts, alertedJob(found.job));
    return;
  }
  // Another runner won it, it stopped being due, or it vanished. Not ours,
  // and not an error.
  if (found.kind === "none") {
    await leaveRun(run);
    return;
  }
  const job = found.job;
  result.claimed += 1;

  const outcome = await runOne(deps, job, runnerId, now, pass.deadline, run);
  if (outcome === LEASE_LOST) {
    result.unrecorded += 1;
    await leaveRun(run);
    return;
  }
  if (outcome === CANCELLED_BEFORE_START) {
    await endCancelledBeforeStart(deps, job, pass, run, alerts, result);
    return;
  }
  await recordOutcome(deps, job, outcome, run, alerts, result);
}

/**
 * A job cancelled after the claim and before its handler ran: nothing ran, so
 * the attempt is not charged, and the job ends `cancelled`.
 */
async function endCancelledBeforeStart(
  deps: RunJobsDeps,
  job: JobRow,
  pass: PassContext,
  run: SystemRun | undefined,
  alerts: JobFailureAlerts,
  result: RunJobsResult
): Promise<void> {
  const wrote = await deps.store.cancelBeforeStart({
    id: job.id,
    runnerId: pass.runnerId,
    attemptCount: job.attemptCount,
    now: pass.now(),
    ...runEndOf(run, job.attemptCount),
  });
  countOutcome(result, wrote ? "cancelled" : null);
  if (wrote) await reportCancelled(alerts, alertedJob(job));
  else await leaveRun(run);
}

/**
 * Record what an attempt that ran decided, fenced to this runner's lease, and
 * tell the failure alert what was recorded.
 */
async function recordOutcome(
  deps: RunJobsDeps,
  job: JobRow,
  outcome: AttemptEnd,
  run: SystemRun | undefined,
  alerts: JobFailureAlerts,
  result: RunJobsResult
): Promise<void> {
  const alerted = alertedJob(job);
  const { failedReason, ...attempt } = outcome;
  const earlier = await earlierFailuresFixedBy(alerts, alerted, attempt);
  // The key the claimed job holds, kept by a failure for good so a person's
  // Retry gives the same value back.
  const recorded = await deps.store.finalizeOutcome({
    ...attempt,
    dedupeKey: job.dedupeKey,
    ...runEndOf(run, job.attemptCount + 1, failedReason),
  });
  countOutcome(result, recorded);
  if (recorded === null) {
    // The fence refused: the job is another runner's now, and so is its
    // row. What this attempt changed is kept for it all the same.
    await leaveRun(run);
    return;
  }
  // Only a write that landed is reported: one the fence refused belongs to
  // the runner that holds the job now.
  await reportOutcome(alerts, alerted, recorded, attempt, earlier, deps.store);
}

/**
 * The run a write that may end the job records, as the store takes it:
 * nothing for a job with no run.
 */
function runEndOf(
  run: SystemRun | undefined,
  attempts: number,
  failedReason?: string
): { run?: JobRunEnd } {
  if (run === undefined) return {};
  return {
    run: {
      run,
      attempts,
      ...(failedReason === undefined ? {} : { failedReason }),
    },
  };
}

/**
 * The run of one attempt at `job`, or `undefined` for a sweep, a runner with
 * no database to record on, or one whose run could not be opened (the job
 * then runs as it would with no run: its writes recorded as they are made).
 */
async function openRun(
  deps: RunJobsDeps,
  job: JobRow
): Promise<SystemRun | undefined> {
  if (deps.runTarget === undefined) return undefined;
  if (deps.registry.get(job.slug)?.sweep === true) return undefined;
  try {
    return await openJobRun(deps.runTarget, job);
  } catch {
    return undefined;
  }
}

/**
 * Leave a run this runner will not end: one whose job it did not claim, or
 * whose lease passed to another runner. What it changed is kept for the
 * attempt that ends the job (`setAsideSystemRun`); a run that changed nothing
 * keeps nothing. Never throws.
 */
async function leaveRun(run: SystemRun | undefined): Promise<void> {
  if (run !== undefined) await setAsideSystemRun(run);
}

/** The runner's own logger, when the install has one. */
function runnerLogger(): Pick<Logger, "warn"> | undefined {
  return container.has("logger") ? container.get<Logger>("logger") : undefined;
}

/**
 * The job as the failure alert asks about it: whether a person retried it
 * after it failed for good, which is when it may have an alert of its own.
 */
function alertedJob(job: JobRow): FailedJob {
  return {
    id: job.id,
    slug: job.slug,
    dedupeKey: job.dedupeKey,
    retried: wasRetried(job.personActions),
    // Reported while it stayed queued (a Stuck job, or one whose type no
    // instance knew), so it has an alert of its own its success fixes.
    reported: job.alertedAt != null,
  };
}

/**
 * The work's open failures a finishing job will fix, read while it still
 * holds its key: once the finish is written the key is free, and another job
 * of the same work may fail and raise an alert this finish must not fix. Only
 * a job that finished under a key, or a retried one, has any.
 */
async function earlierFailuresFixedBy(
  alerts: JobFailureAlerts,
  job: FailedJob,
  outcome: FinalizeInput
): Promise<readonly FailedJobItem[]> {
  if (outcome.outcome !== "done") return [];
  if (job.dedupeKey === null && job.retried !== true && job.reported !== true) {
    return [];
  }
  return alerts.earlierFailures(job);
}

/**
 * Tell the failure alert what a recorded attempt did: a job that failed for
 * good raises it, a job that finished fixes its work's earlier failures, and
 * a job that ended cancelled (a person cancelled it while it ran, and the
 * attempt failed) raises none and fixes its own. A retry is none of these.
 * None of the calls throws, so the pass goes on whatever the alert's writes
 * do.
 */
async function reportOutcome(
  alerts: JobFailureAlerts,
  job: FailedJob,
  recorded: RecordedOutcome,
  attempt: FinalizeInput,
  earlier: readonly FailedJobItem[],
  store: Pick<JobsStore, "forgetReport">
): Promise<void> {
  if (recorded === "failed") {
    // When the failure was written: the time finalize stamped on the row,
    // which names this failure's item.
    await alerts.failed(job, attempt.lastError ?? "", attempt.now);
  } else if (recorded === "stuck" && attempt.alerted !== undefined) {
    // A Stuck job is reported only when the decision made before the write
    // said so (`reportStuck`), and that write landed carrying the record of
    // it: one report per decision, by the one runner whose write landed.
    const told = await alerts.failed(
      { ...job, stuck: true },
      attempt.lastError ?? "",
      attempt.now
    );
    // Not recorded (the alert logged why): the record written with the
    // attempt is taken back, so the next failure is reported rather than
    // passing as already told.
    if (told === false) await forgetReport(store, job.id, attempt.alerted);
  } else if (recorded === "done") {
    await alerts.finished(job, earlier);
  } else if (recorded === "cancelled") {
    await reportCancelled(alerts, job);
  }
}

/**
 * Take back a Stuck job's record of a report that was not recorded. Never
 * throws: a failed write leaves the record, and the job is reported again
 * once its error changes or a day has passed, as before.
 */
async function forgetReport(
  store: Pick<JobsStore, "forgetReport">,
  id: string,
  alerted: { fingerprint: string }
): Promise<void> {
  try {
    await store.forgetReport?.({ id, fingerprint: alerted.fingerprint });
  } catch {
    // The pass goes on: reporting is not the job's work.
  }
}

/**
 * A job ended as `cancelled`: only a retried one can have a failure alert of
 * its own, and that alert is fixed. Never throws.
 */
async function reportCancelled(
  alerts: JobFailureAlerts,
  job: FailedJob
): Promise<void> {
  if (job.retried === true) await alerts.cancelled(job);
}

/**
 * Record what one attempt did — but only once its write actually landed.
 *
 * Counting when the decision was MADE would report an attempt as both done and
 * unrecorded whenever the fence refuses it, overstating completed work to
 * whatever reads the result.
 */
function countOutcome(
  result: RunJobsResult,
  recorded: RecordedOutcome | null
): void {
  if (recorded === null) {
    result.unrecorded += 1;
    return;
  }
  if (recorded === "done") result.done += 1;
  else if (recorded === "failed") result.failed += 1;
  // Below, with a retry: a Stuck job runs again.
  else if (recorded === "cancelled") result.cancelled += 1;
  else result.retried += 1;
}

/**
 * Establish identity, run the handler, and decide what to record.
 *
 * Returns the finalize input rather than writing it, so the single write site
 * above can also observe whether the fence let it through.
 */
async function runOne(
  deps: RunJobsDeps,
  job: JobRow,
  runnerId: string,
  now: () => Date,
  /** When this job should stop, handed to the handler: the pass's own deadline at the latest. */
  deadline: Date,
  /** The job's run, which the handler's writes are counted into. */
  run: SystemRun | undefined
): Promise<AttemptEnd | typeof LEASE_LOST | typeof CANCELLED_BEFORE_START> {
  const terminal = (lastError: string): AttemptEnd => {
    return {
      id: job.id,
      runnerId,
      outcome: "failed",
      nextAttemptAt: null,
      lastError,
      now: now(),
      // The refusal's own code (`JOB_IDENTITY_DISABLED`), never any text.
      failedReason: failureCode({ code: lastError }),
    };
  };

  const definition = deps.registry.get(job.slug);
  if (definition === undefined) {
    return deferUnregistered(job, runnerId, now);
  }
  // The job type's retry policy, its defaults decided in one place: how long
  // to wait, how many attempts, and whether to keep trying once they run out.
  const policy =
    deps.registry.retryPolicy(job.slug) ?? retryPolicyOf(definition);

  const attempt = job.attemptCount + 1;
  /**
   * Record this attempt as failed, and let the backoff policy decide whether
   * another one follows.
   *
   * Every failure below reaches the same decision with the same arguments, and
   * stating it once is what keeps the three of them from drifting into three
   * slightly different answers to "what happens when this job errors".
   */
  const failed = (error: unknown): AttemptEnd => ({
    ...decide(job, attempt, policy, {
      lastError: error instanceof Error ? error.message : String(error),
      code: failureCode(error),
      runnerId,
      now,
      random: deps.random,
    }),
    // For the job's row, should this failure end it: a code, never a message.
    failedReason: failureCode(error),
  });

  const stillOurs = await deps.store.markAttempt(
    job.id,
    runnerId,
    attempt,
    now()
  );
  // The lease went to a successor between the claim and this write. Running the
  // handler now would do the work twice, and the fence would refuse to record
  // it either way — so stop, and leave the row to whoever holds it.
  if (!stillOurs) return LEASE_LOST;

  // The identity READS can fail — a transient RBAC database error, say — and
  // that is a different thing from the identity being gone. Letting it throw
  // would abort the whole pass after this row was claimed: the row keeps its
  // lease until expiry, later candidates are never reached, and a persistent
  // lookup failure on an early row aborts every scheduled drain instead of
  // exhausting one job's retry budget.
  // An exit before the handler starts: should a person have cancelled the job
  // meanwhile, it ends cancelled with the attempt that never ran given back,
  // as `cancelBeforeStart` gives it back.
  const notStarted = (input: AttemptEnd): AttemptEnd => ({
    ...input,
    attemptCountIfCancelled: job.attemptCount,
  });
  let identity: Awaited<ReturnType<typeof resolveRunAs>>;
  try {
    identity = await resolveRunAs(deps.runAs, job.runAsUserId);
  } catch (error) {
    return notStarted(failed(error));
  }
  // Terminal, not retried: a deleted or deactivated user does not come back on
  // the next pass, and retrying would cycle an unrunnable row forever.
  if (!identity.ok) return notStarted(terminal(identity.reason));

  // Re-prove ownership before starting the handler. `markAttempt` fenced the
  // row, but resolving the identity above is two database reads, and a lease
  // that expires while they are in flight lets a successor claim the row. This
  // runner would then wake up and start the handler anyway, because renewal
  // does not begin until `withLeaseRenewal` — so the fence it passed describes
  // a lease it no longer holds. `confirmStart` is fenced on `lockedBy`, so one
  // write both extends the lease and answers whether it is still ours. It is
  // also fenced on the cancel mark: a person who cancelled the job after the
  // claim stops the handler from starting at all.
  let start: StartConfirmation;
  try {
    start = await deps.store.confirmStart(
      job.id,
      runnerId,
      now(),
      deps.leaseMs ?? DEFAULT_LEASE_MS
    );
  } catch (error) {
    // A transient adapter error on the fence is not a verdict about ownership,
    // and it must not escape: this sits between the two failure boundaries, so
    // a rejection here would abort `runJobs` outright — leaving this row leased
    // and skipping every later candidate in the batch. One unlucky write would
    // stop the whole drain. Charged as an ordinary attempt instead, so the job
    // retries on its own backoff.
    return notStarted(failed(error));
  }
  if (start === "lost") return LEASE_LOST;
  if (start === "cancelled") return CANCELLED_BEFORE_START;

  try {
    // Renew while the handler works. The lease is otherwise a wall-clock guess
    // about how long the work takes, and a handler that outruns it is reclaimed
    // and run a second time CONCURRENTLY — the fence refuses the stale runner's
    // write but cannot undo what it already did outside the database. Renewal
    // makes the lease track the work instead of predicting it.
    await withLeaseRenewal(deps, job, runnerId, now, () =>
      inRun(run, () =>
        definition.handler(job.input as never, {
          // Handed over so a handler can be idempotent about what it does
          // OUTSIDE this database, which is the only half the fence cannot
          // protect. The row id is stable across attempts; the attempt number is
          // deliberately not offered as the dedupe signal, for the reason its
          // own documentation gives.
          jobId: job.id,
          attempt,
          user: identity.user,
          now: now(),
          content: createJobContentApi(identity.user, deps.contentApi),
          // A FRESH Date per invocation, from the pass's fixed instant. `Date` is
          // mutable, so handing every handler the same object lets one that calls
          // `setTime` on it — applying a safety margin, say — silently move the
          // deadline every later job in this pass is given. Copying costs nothing
          // and makes the value behave the way its readers assume it does.
          deadline: new Date(deadline.getTime()),
        })
      )
    );
  } catch (error) {
    // The handler says no later attempt could do the work, so its attempts
    // left are not spent on it. Kept as a code alone, as `terminal` keeps a
    // refusal: never the error's own text.
    if (isUnrecoverableJobError(error)) {
      // A job that keeps trying goes straight to Stuck instead: ended, a
      // sweep or a schedule's job would only be queued again by the next
      // pass or window, failing and alerting every time.
      if (policy.whenExhausted !== "keepTrying") {
        return terminal(failureCode(error));
      }
      const code = failureCode(error);
      return {
        ...stuckEnd(job, policy, {
          lastError: code,
          code,
          runnerId,
          now,
          random: deps.random,
        }),
        failedReason: code,
      };
    }
    return failed(error);
  }

  return {
    id: job.id,
    runnerId,
    outcome: "done",
    nextAttemptAt: null,
    lastError: null,
    now: now(),
  };
}

/**
 * What an attempt decided to record, and, for a failure, why as a code: kept
 * for the job's row, never stored on the job.
 */
type AttemptEnd = FinalizeInput & { failedReason?: string };

/** Run `work` inside `run`, when the job has one. */
function inRun<T>(
  run: SystemRun | undefined,
  work: () => Promise<T>
): Promise<T> {
  return run === undefined ? work() : runInSystemRun(run, work);
}

/** How long a job whose type no instance knows waits before it is tried again. */
const UNREGISTERED_DEFER_MS = 10 * 60 * 1000;

/** The code a failure to find a job's type is fingerprinted under. */
const UNREGISTERED_CODE = "JOB_TYPE_UNREGISTERED";

/**
 * A job whose type this instance does not know, deferred ten minutes
 * without charging an attempt.
 *
 * During a rolling deployment an instance that has not been replaced yet does
 * not know a slug the new instances already enqueue. Charging that to the job's
 * retry budget lets the old workers exhaust it before a new one gets a turn —
 * the job then fails permanently for a reason that had already fixed itself.
 *
 * The row is still never silently skipped: the reason is recorded, so a type
 * genuinely deleted while rows were queued shows up in the admin instead of
 * cycling invisibly. Ten minutes rather than a second, so such a row is not
 * read on every pass forever. Found unknown a second time running (ten
 * minutes on, longer than a rolling deploy takes), it is marked Stuck and
 * reported once, as a recurring job that keeps failing is; a person may
 * discard it from the jobs screen.
 */
function deferUnregistered(
  job: JobRow,
  runnerId: string,
  now: () => Date
): FinalizeInput {
  const at = now();
  const lastError = `No job type is registered for "${job.slug}".`;
  const fingerprint = jobErrorFingerprint(
    job.slug,
    UNREGISTERED_CODE,
    lastError
  );
  const deferred = {
    id: job.id,
    runnerId,
    nextAttemptAt: new Date(at.getTime() + UNREGISTERED_DEFER_MS),
    lastError,
    now: at,
    errorFingerprint: fingerprint,
  };
  const stuckSince = job.stuckSince ?? null;
  if (stuckSince === null && (job.errorFingerprint ?? null) !== fingerprint) {
    return { ...deferred, outcome: "retry" };
  }
  return {
    ...deferred,
    outcome: "stuck",
    stuckSince: stuckSince ?? at,
    ...reportStuck(job, fingerprint, at),
  };
}

/** What a failed attempt's decision is made from, beside the job and its policy. */
interface FailureFacts {
  lastError: string;
  /** The failure's code (`failureCode`), part of its fingerprint. */
  code: string;
  runnerId: string;
  now: () => Date;
  random: (() => number) | undefined;
}

/**
 * Retry, give up, or keep trying as Stuck, per the job type's policy. Every
 * failure carries its fingerprint, so a later one can be told to be the same
 * error.
 */
function decide(
  job: JobRow,
  attempt: number,
  policy: ResolvedJobRetryPolicy,
  facts: FailureFacts
): FinalizeInput {
  const at = facts.now();
  // Already Stuck and keeping on trying (Stuck early by an unrecoverable
  // error, then a person's Retry now): any failure leaves it Stuck on its
  // slow schedule and goes through the report decision, rather than back to
  // the ordinary back-off with attempts to spare and nothing said.
  if (
    policy.whenExhausted === "keepTrying" &&
    (job.stuckSince ?? null) !== null
  ) {
    return stuckEnd(job, policy, facts);
  }
  const decision = nextAttempt({
    attemptCount: attempt,
    maxAttempts: policy.maxAttempts,
    now: at,
    random: facts.random,
    baseMs: policy.baseMs,
    capMs: policy.capMs,
  });
  if (decision.outcome === "retry") {
    return {
      id: job.id,
      runnerId: facts.runnerId,
      outcome: "retry",
      nextAttemptAt: decision.at,
      lastError: facts.lastError,
      now: at,
      errorFingerprint: jobErrorFingerprint(
        job.slug,
        facts.code,
        facts.lastError
      ),
    };
  }
  if (policy.whenExhausted === "keepTrying") {
    return stuckEnd(job, policy, facts);
  }
  return {
    id: job.id,
    runnerId: facts.runnerId,
    outcome: "failed",
    nextAttemptAt: null,
    lastError: facts.lastError,
    now: at,
    errorFingerprint: jobErrorFingerprint(
      job.slug,
      facts.code,
      facts.lastError
    ),
  };
}

/**
 * A job that keeps trying, out of attempts: it stays queued under its key as
 * Stuck (since when it first became so), due again on its slow schedule, and
 * reported when `shouldReportStuck` says.
 */
function stuckEnd(
  job: JobRow,
  policy: ResolvedJobRetryPolicy,
  facts: FailureFacts
): FinalizeInput {
  const at = facts.now();
  const fingerprint = jobErrorFingerprint(
    job.slug,
    facts.code,
    facts.lastError
  );
  return {
    id: job.id,
    runnerId: facts.runnerId,
    outcome: "stuck",
    nextAttemptAt: keepTryingAt(at, policy.keepTryingEveryMs, facts.random),
    lastError: facts.lastError,
    now: at,
    errorFingerprint: fingerprint,
    stuckSince: job.stuckSince ?? at,
    ...reportStuck(job, fingerprint, at),
  };
}

/**
 * The record of a report, when this failure of a Stuck job is to be
 * reported: written with the attempt, which is what makes it one report.
 */
function reportStuck(
  job: JobRow,
  fingerprint: string,
  at: Date
): Pick<FinalizeInput, "alerted"> {
  const report = shouldReportStuck({
    wasStuck: (job.stuckSince ?? null) !== null,
    fingerprint,
    alertedFingerprint: job.alertedFingerprint ?? null,
    alertedAt: job.alertedAt ?? null,
    now: at,
  });
  return report ? { alerted: { fingerprint, at } } : {};
}

/**
 * Run `work`, extending the lease at an interval until it settles.
 *
 * Renewal stops as soon as the store reports the lease is no longer this
 * runner's: continuing would be issuing writes that can never apply, and the
 * job has already been taken over.
 *
 * The interval is always cleared, including when `work` throws — a timer left
 * running would hold the process open and keep renewing a lease for a handler
 * that is no longer executing.
 */
async function withLeaseRenewal<T>(
  deps: RunJobsDeps,
  job: JobRow,
  runnerId: string,
  now: () => Date,
  work: () => Promise<T>
): Promise<T> {
  const leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
  const every = deps.renewIntervalMs ?? Math.floor(leaseMs / 3);
  // A non-positive interval would schedule a timer that fires continuously.
  if (every <= 0) return work();

  const timer = setInterval(() => {
    void deps.store
      .renewLease(job.id, runnerId, now(), leaseMs)
      .then(held => {
        if (!held) clearInterval(timer);
      })
      .catch(() => {
        // Renewal is best-effort: a failed extension is not a reason to fail
        // the job, and the lease simply lapses as it would have anyway.
      });
  }, every);
  // Never keep the process alive for a renewal timer.
  timer.unref?.();

  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}
