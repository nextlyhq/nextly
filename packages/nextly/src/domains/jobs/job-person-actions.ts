/**
 * A person's Retry and Cancel on one background job: the one rule every door
 * uses. The REST routes and the Direct API call these functions, and a
 * command-line door is meant to call them too, so what each does for each
 * state, and who may do it, is decided here and nowhere else.
 *
 * ## Who may
 *
 * Whoever may manage background jobs ({@link MANAGE_BACKGROUND_JOBS}), the
 * permission that already guards reading and running the queue. A door hands
 * over the caller it authenticated, or `null` for the site's own trusted
 * code, and the check runs here, first, before the job is even read: a caller
 * without the permission learns nothing about the job, and nothing changes.
 *
 * ## What Retry does
 *
 * A failed job is queued again as the SAME job: the same row, id, input and
 * run-as person, with a fresh set of attempts, due at once. The id is the key
 * a handler gives anything it does outside the database, so a retried job
 * that had partly worked is recognised by its own handler; a new row would
 * get a new key and could repeat that work. Refused when its run-as person is
 * deleted or deactivated, the same rule the runner applies before an attempt,
 * since the job could only fail again for the same reason.
 *
 * ## What Cancel does, by status
 *
 * - Waiting or retrying: ends as `cancelled` and never runs.
 * - Running: no further attempt. The attempt in flight is not interrupted
 *   (a handler has no way to be stopped safely); the runner reads the cancel
 *   mark when it records it, so a success stays a success and a failure ends
 *   the job as `cancelled` instead of being retried.
 * - Failed: ends as `cancelled`, kept until retention removes it, and its
 *   failure alert is fixed.
 * - A recurring sweep: refused, since the next pass queues it again and a
 *   cancel would mean nothing. Retry refuses a sweep for the same reason: a
 *   retried sweep would only run beside the copy the next pass queues.
 *
 * ## Retry now, on a Stuck job
 *
 * A job that keeps trying and ran out of attempts is Stuck: still queued,
 * under its dedupe key, tried on a slow schedule. Retry on it is "Retry now":
 * the same row is made due at once, and the record of what was reported is
 * cleared, so a failure of this try is reported again. Its attempts and its
 * Stuck mark are kept: a success ends it, a failure leaves it Stuck. Allowed
 * on a Stuck sweep too, since it is the sweep's one queued copy and nothing
 * else would run beside it. Refused while a runner is trying it right now.
 * Cancel of a Stuck job that is not a sweep discards it as any waiting job
 * is cancelled; a Stuck sweep is never cancelled, for the reason above.
 *
 * ## Repeated and simultaneous requests
 *
 * Each change is one conditional write naming the state it moves the job
 * from, so a runner claiming the job at the same moment either wins the
 * claim, and the cancel then sees a running job, or sees the cancel and does
 * not claim it; never both. A request repeated after it took effect (a second
 * Retry of a job already queued again by one, a second Cancel of a cancelled
 * job or of a running one already marked) changes nothing and answers as the
 * first did. A second Cancel of a marked job whose attempt stopped without
 * recording anything, its lease run out, ends the job as `cancelled` without
 * a second entry: the first Cancel is the one recorded.
 *
 * Who acted and when is kept on the job as a short list, for the jobs screen
 * to show on its row. It is display data, not an activity record: each
 * action that took effect also writes the person's activity row, in the same
 * transaction as the write that made it (`job-person-action-row`). A repeat
 * writes neither, and a row the log refuses fails the action.
 *
 * @module domains/jobs/job-person-actions
 */

import {
  authorizeCallerForAny,
  isErrorResponse,
  type AuthContext,
} from "../../auth/middleware";
import { toNextlyAuthError } from "../../auth/middleware/to-nextly-error";
import type { RequestActor } from "../../auth/request-actor";
import { container } from "../../di/container";
import { NextlyError } from "../../errors";
import type { Logger } from "../../services/shared";
import { resolveRunAs, type RunAsDeps } from "../../shared/lib/resolve-run-as";
import { rowLockStrength, type RowLockServer } from "../../shared/lib/row-lock";
import type { SystemPermission } from "../auth/system-write-policy";

import type { JobActionRefusalReason } from "./job-action-refusal";
import { jobFailureAlerts, type JobFailureAlerts } from "./job-failed-notice";
import {
  lastPersonAction,
  wasRetried,
  withPersonAction,
  type JobPersonAction,
} from "./job-person-action-record";
import {
  recordJobPersonActionIn,
  type JobPersonActionDone,
} from "./job-person-action-row";
import { isSweepJob, type JobRegistry } from "./job-registry";
import { databaseRunAs, type UsersReadDb } from "./job-run-as";
import {
  JobsRepository,
  jobsDatabaseIn,
  type JobRow,
  type JobsDatabase,
  type JobsTx,
} from "./jobs-repository";

/** What a person needs to retry or cancel a job: manage background jobs. */
const MANAGE_BACKGROUND_JOBS: {
  readonly anyOf: readonly SystemPermission[];
} = { anyOf: [{ action: "manage", resource: "background-jobs" }] };

/** How often a write that found the job changed is tried again. */
const WRITE_ATTEMPTS = 3;

/** What a Retry or a Cancel needs. */
export interface JobPersonActionDeps {
  /** The jobs table, and the people and keys an action is recorded as. */
  db: JobsDatabase;
  /** Which jobs are sweeps. */
  registry: Pick<JobRegistry, "get">;
  /** The run-as reads the runner uses, so a Retry refuses what it would. */
  runAs: RunAsDeps;
  /** Fixes a cancelled job's failure alert. */
  alerts: Pick<JobFailureAlerts, "cancelled">;
  /** The server facts the lock on who acted depends on (see `personName`). */
  rowLock: RowLockServer;
  now?: () => Date;
}

/**
 * The installed site's deps: its database, its job registry, the runner's
 * run-as reads and the failure alert, each from the container, as every door
 * uses them.
 */
export function installedJobPersonActionDeps(): JobPersonActionDeps {
  const db = container.get<
    JobsDatabase & UsersReadDb & { getCapabilities(): RowLockServer }
  >("adapter");
  const { dialect, sharedRowLock } = db.getCapabilities();
  return {
    db,
    rowLock: { dialect, sharedRowLock },
    registry: container.get<JobRegistry>("jobRegistry"),
    runAs: databaseRunAs(db),
    alerts: jobFailureAlerts(
      container.has("logger") ? container.get<Logger>("logger") : undefined
    ),
  };
}

/** Which job, and who is asking. */
export interface JobPersonActionCall {
  id: string;
  /**
   * The caller the door authenticated, judged here before anything is read,
   * or `null` for the site's own trusted code.
   */
  caller: AuthContext | null;
  /** Who is recorded as having acted; `undefined` names nobody. */
  actor: RequestActor | undefined;
}

/** What an action did: the job as it stands now, and words for the person. */
export interface JobPersonActionResult {
  message: string;
  job: JobRow;
}

/** Refused as the REST route for the same action refuses it. */
async function authorize(caller: AuthContext | null): Promise<void> {
  if (caller === null) return;
  const decision = await authorizeCallerForAny(caller, [
    ...MANAGE_BACKGROUND_JOBS.anyOf,
  ]);
  if (isErrorResponse(decision)) throw toNextlyAuthError(decision);
}

/** The job, or a not-found refusal naming nothing about it. */
async function jobOrRefuse(
  repository: JobsRepository,
  id: string
): Promise<JobRow> {
  const job = await repository.findById(id);
  if (job === null) throw NextlyError.notFound({ logContext: { jobId: id } });
  return job;
}

/**
 * A refusal, with words a person can act on and its reason for a client. The
 * reason the log records and the one the client reads are the same value.
 */
function refused(
  message: string | undefined,
  reason: JobActionRefusalReason,
  logContext: Record<string, unknown>
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    ...(message === undefined ? {} : { message }),
    data: { reason },
    logContext: { ...logContext, reason },
  });
}

/** A refusal over the job's state. */
function refuse(
  message: string,
  job: JobRow,
  reason: JobActionRefusalReason
): NextlyError {
  return refused(message, reason, {
    jobId: job.id,
    slug: job.slug,
    state: job.state,
  });
}

/** The job changed under every attempt to write: ask the person to retry. */
function changedTooOften(id: string): NextlyError {
  return refused(undefined, "changed", { jobId: id });
}

/**
 * A person's stored id with their name, else their email (`null` for
 * neither); `undefined` for no such person. Read under the existence
 * check's row lock inside the action's transaction: shared where the server
 * accepts it, `FOR UPDATE` on MySQL servers that reject `FOR SHARE` (MariaDB,
 * TiDB), none on SQLite, whose transaction already holds the write lock. So
 * the person's deletion, which locks their row, either ends before (they are gone here) or waits until the action is written (and its
 * erasure then finds it).
 */
async function personName(
  db: JobsDatabase,
  id: string,
  rowLock: RowLockServer
): Promise<{ id: string; name: string | null } | undefined> {
  const strength = rowLockStrength(rowLock, "existence-check");
  const [user] = await db.select<{
    id: unknown;
    name: unknown;
    email: unknown;
  }>("users", {
    columns: ["id", "name", "email"],
    where: { and: [{ column: "id", op: "=", value: id }] },
    limit: 1,
    ...(strength === "share" ? { forShare: true } : {}),
    ...(strength === "update" ? { forUpdate: true } : {}),
  });
  if (user === undefined) return undefined;
  // The id as the account stores it, not as the caller spelled it: MySQL
  // finds the account whatever the letter case, and the person's deletion
  // erases the entries naming the stored id.
  const stored = String(user.id);
  if (typeof user.name === "string" && user.name.length > 0) {
    return { id: stored, name: user.name };
  }
  return {
    id: stored,
    name: typeof user.email === "string" ? user.email : null,
  };
}

/** An API key's label, or `null` for no such key. */
async function keyName(db: JobsDatabase, id: string): Promise<string | null> {
  const [key] = await db.select<{ name: unknown }>("api_keys", {
    columns: ["name"],
    where: { and: [{ column: "id", op: "=", value: id }] },
    limit: 1,
  });
  return typeof key?.name === "string" ? key.name : null;
}

/**
 * Who acted, as the job keeps it: a person's name (else their email) or a
 * key's label, read once now, so the row still says who after a rename, for
 * as long as the job is kept. A person whose account is already deleted is
 * recorded as erased, as their deletion would have left the entry. The site's
 * own code, or an actor that is neither a person nor a key, is nobody.
 */
async function whoActed(
  db: JobsDatabase,
  actor: RequestActor | undefined,
  rowLock: RowLockServer
): Promise<JobPersonAction["by"]> {
  if (actor?.type === "user" && actor.id !== undefined) {
    const person = await personName(db, actor.id, rowLock);
    return person === undefined
      ? { type: "user", id: null, name: null, erased: true }
      : { type: "user", id: person.id, name: person.name };
  }
  if (actor?.type === "apiKey") {
    const id = actor.id ?? null;
    return {
      type: "apiKey",
      id,
      name: id === null ? null : await keyName(db, id),
    };
  }
  return null;
}

/**
 * Record who acts and write the action in one transaction: the actor's row is
 * read under a row lock there (see `personName`), so the person's deletion
 * and this write are serialized, and a deleted person's name never lands
 * after their deletion's erasure ran. `write` gets the transaction as the
 * jobs repository's database, who acted, and the transaction itself, which
 * the action's activity row is written in.
 *
 * The locks come in one order: the person's account, then the job's row the
 * write takes, then the activity row, which checks the account already held.
 */
function inActionTransaction<T>(
  deps: JobPersonActionDeps,
  call: JobPersonActionCall,
  write: (
    repository: JobsRepository,
    by: JobPersonAction["by"],
    tx: JobsTx
  ) => Promise<T>
): Promise<T> {
  return deps.db.transaction(async tx => {
    const db = jobsDatabaseIn(tx);
    return write(
      new JobsRepository(db),
      await whoActed(db, call.actor, deps.rowLock),
      tx
    );
  });
}

/** Whether an attempt holds the job right now. */
function isRunning(job: JobRow, now: Date): boolean {
  return job.lockedUntil !== null && job.lockedUntil.getTime() > now.getTime();
}

/**
 * One step of an action against the job as just read: the answer, or `null`
 * when its write found the job changed since the read.
 */
type ActionStep = (
  job: JobRow,
  at: Date
) => Promise<JobPersonActionResult | null>;

/**
 * Run an action: the caller judged first, before the job is read or changed;
 * then the job read and the step tried, again on a fresh read when its write
 * found the job changed in between, a few times at most.
 */
async function act(
  deps: JobPersonActionDeps,
  call: JobPersonActionCall,
  step: ActionStep
): Promise<JobPersonActionResult> {
  // A precondition: judged before the job is read or changed.
  await authorize(call.caller);
  const now = deps.now ?? (() => new Date());
  const repository = new JobsRepository(deps.db);
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const job = await jobOrRefuse(repository, call.id);
    const answer = await step(job, now());
    if (answer !== null) return answer;
  }
  throw changedTooOften(call.id);
}

/**
 * The job as a write that landed left it, read in the write's own
 * transaction, or `null` for a write that matched nothing. Read there rather
 * than after the commit: a retried job is waiting and holds its key again, so
 * work done another way may withdraw it the moment the commit lands, and the
 * answer must still describe the action that was taken.
 *
 * A write that landed is recorded, in the same transaction, as `done` by the
 * caller's actor; `done` absent records nothing (a Cancel settling one
 * already requested, whose request was the action recorded).
 *
 * The row's attempts are the job's as this transaction reads it after its
 * write took the job's lock, for a Cancel: a runner may have run another
 * attempt between the read the action was judged on and its write, which a
 * Cancel's write is not fenced on. A Retry's are the job's as read: its
 * write lands only on a failed job, which no runner claims, and it resets
 * the count the row says the job had made.
 */
async function afterWrite(
  repository: JobsRepository,
  written: {
    tx: JobsTx;
    call: JobPersonActionCall;
    job: JobRow;
    done: JobPersonActionDone | undefined;
  },
  wrote: boolean
): Promise<JobRow | null> {
  if (!wrote) return null;
  const { tx, call, job, done } = written;
  const after = await repository.findById(job.id);
  if (done !== undefined) {
    const attempts =
      done === "retried" ? job.attemptCount : (after ?? job).attemptCount;
    await recordJobPersonActionIn(
      tx,
      { ...job, attemptCount: attempts },
      done,
      call.actor
    );
  }
  return after;
}

/** The answer for a write that landed, or `null` for one that did not. */
function answered(
  job: JobRow | null,
  message: string
): JobPersonActionResult | null {
  return job === null ? null : { message, job };
}

/**
 * Refuse either action on one of the site's recurring sweeps: every pass
 * queues it again, so a retry would only run a second copy beside the one
 * queued, and a cancel would mean nothing. Asked before anything else about
 * the job, so the answer does not depend on the sweep's state.
 */
function refuseSweep(
  deps: JobPersonActionDeps,
  job: JobRow,
  done: "retried" | "cancelled"
): void {
  if (!isSweepJob(deps.registry, job.slug)) return;
  throw refuse(
    `This job runs automatically on every pass, so it can't be ${done}.`,
    job,
    "sweep"
  );
}

/** Whether the job is Stuck: still queued, with its Stuck mark set. */
function isStuck(job: JobRow): boolean {
  return job.state === "pending" && job.stuckSince != null;
}

/**
 * "Retry now" of a Stuck job: due at once, with nothing on record as
 * reported, and the person recorded as having retried it. A repeat, while it
 * is already due and nothing is on record as reported, changes nothing;
 * refused while a runner is trying it.
 */
async function retryStuckJobNow(
  deps: JobPersonActionDeps,
  call: JobPersonActionCall,
  job: JobRow,
  at: Date
): Promise<JobPersonActionResult | null> {
  if (isRunning(job, at)) {
    throw refuse(
      "This job is being tried right now. Wait for this try to finish.",
      job,
      "running"
    );
  }
  // Before anything is written, as Retry checks it.
  await refuseUnrunnableRunAs(deps, job);
  // Only a repeat changes nothing: due, AND its report record already
  // cleared by the earlier Retry now. A job its slow schedule made due, with
  // a report on record, still takes the write: the person asked for this
  // try, so its failure is reported. On a scheduler that calls the jobs
  // route rarely, a Stuck job is due for most of each hour, so skipping the
  // write there would leave most Retry nows silent on failure.
  const due =
    job.nextAttemptAt === null || job.nextAttemptAt.getTime() <= at.getTime();
  if (due && (job.alertedFingerprint ?? null) === null) {
    return { message: "This job is already due to run on the next pass.", job };
  }
  const retried = await inActionTransaction(
    deps,
    call,
    async (inTx, by, tx) => {
      const wrote = await inTx.makeStuckDueNow({
        id: job.id,
        personActions: withPersonAction(job.personActions, "retry", by, at),
        readPersonActions: job.personActions,
        now: at,
      });
      return afterWrite(inTx, { tx, call, job, done: "retried" }, wrote);
    }
  );
  return answered(
    retried,
    "Trying it again on the next pass. If it fails again, you'll get an alert."
  );
}

/**
 * Queue a failed job again: the same job, with a fresh set of attempts, due
 * at once, and the person recorded as having retried it. A Stuck job is
 * tried again now instead (`retryStuckJobNow`). See the module note.
 *
 * @throws {NextlyError} `FORBIDDEN` or `AUTH_REQUIRED` for a caller who may
 *   not manage background jobs, before anything is read; `NOT_FOUND` for no
 *   such job; `CONFLICT` for a recurring sweep that is not Stuck, a job that
 *   is not failed or Stuck, a Stuck job being tried right now, or one whose
 *   run-as person is deleted or deactivated.
 */
export function retryJob(
  deps: JobPersonActionDeps,
  call: JobPersonActionCall
): Promise<JobPersonActionResult> {
  return act(deps, call, async (job, at) => {
    if (isStuck(job)) return retryStuckJobNow(deps, call, job, at);
    const settled = await retrySettled(deps, job);
    if (settled !== undefined) return settled;
    const requeued = await inActionTransaction(
      deps,
      call,
      async (inTx, by, tx) => {
        const written = await inTx.requeueFailed({
          id: job.id,
          // The key the job held, as its failure kept it: the same value,
          // given back, never one worked out again.
          dedupeKey: job.releasedDedupeKey,
          personActions: withPersonAction(job.personActions, "retry", by, at),
          readPersonActions: job.personActions,
          now: at,
        });
        // Thrown inside, so the transaction rolls back (on PostgreSQL the
        // refused write has already ended it); the refusal reaches the caller
        // as it was thrown.
        if (written === "superseded") {
          throw refuse(
            "A newer run of the same work is already queued.",
            job,
            "superseded"
          );
        }
        return afterWrite(
          inTx,
          { tx, call, job, done: "retried" },
          written === "requeued"
        );
      }
    );
    return answered(
      requeued,
      "Job queued again. It runs on the next pass, with fresh attempts."
    );
  });
}

/**
 * What Retry answers before it writes anything: refused for a sweep, a job
 * that is not failed, or one whose run-as person the runner would refuse;
 * the job itself for a repeat of a Retry that already took effect; or
 * `undefined` to go on.
 */
async function retrySettled(
  deps: JobPersonActionDeps,
  job: JobRow
): Promise<JobPersonActionResult | undefined> {
  refuseSweep(deps, job, "retried");
  // Already queued again by a Retry, and not finished since: the request is
  // a repeat, and repeating it changes nothing.
  if (
    job.state === "pending" &&
    lastPersonAction(job.personActions)?.action === "retry"
  ) {
    return { message: "This job is already queued or running again.", job };
  }
  if (job.state !== "failed") {
    throw refuse("Only a failed job can be retried.", job, "not-failed");
  }
  await refuseUnrunnableRunAs(deps, job);
  return undefined;
}

/**
 * The runner's own rule for the person a job runs as, so a job it would
 * refuse to run is refused here rather than queued to fail again: by Retry,
 * and by Retry now of a Stuck job, whose next try would otherwise charge an
 * attempt and end it failed without its handler running.
 */
async function refuseUnrunnableRunAs(
  deps: JobPersonActionDeps,
  job: JobRow
): Promise<void> {
  const identity = await resolveRunAs(deps.runAs, job.runAsUserId);
  if (identity.ok) return;
  const inactive = identity.reason === "JOB_IDENTITY_DISABLED";
  throw refuse(
    inactive
      ? "This job can't be retried: the person it runs as is deactivated."
      : "This job can't be retried: the person it runs as no longer exists.",
    job,
    inactive ? "run-as-inactive" : "run-as-missing"
  );
}

/**
 * What Cancel answers before it writes anything: refused for a sweep or a
 * finished job, the job itself for one already cancelled, or `undefined` to
 * go on.
 */
function cancelSettled(
  deps: JobPersonActionDeps,
  job: JobRow
): JobPersonActionResult | undefined {
  refuseSweep(deps, job, "cancelled");
  if (job.state === "cancelled") {
    return { message: "This job is already cancelled.", job };
  }
  if (job.state === "done") {
    throw refuse(
      "This job has already finished, so it can't be cancelled.",
      job,
      "finished"
    );
  }
  if (job.state !== "pending" && job.state !== "failed") {
    throw refuse("This job can't be cancelled now.", job, "not-cancellable");
  }
  return undefined;
}

/**
 * Cancel a running job: mark it for the runner holding it, which records the
 * attempt in flight and starts no other. A repeat changes nothing.
 */
async function requestCancelOf(
  deps: JobPersonActionDeps,
  call: JobPersonActionCall,
  job: JobRow,
  at: Date
): Promise<JobPersonActionResult | null> {
  if (job.cancelRequestedAt !== null) {
    return { message: "Cancel is already requested for this job.", job };
  }
  const runnerId = job.lockedBy;
  if (runnerId === null) return null;
  const marked = await inActionTransaction(deps, call, async (inTx, by, tx) => {
    const wrote = await inTx.requestCancel({
      id: job.id,
      runnerId,
      personActions: withPersonAction(job.personActions, "cancel", by, at),
      readPersonActions: job.personActions,
      // The lease is judged at the write, not when the job was read: a lease
      // that ran out while who acted was read is no attempt to ask. The write
      // then matches nothing, and the job, read again, is cancelled at once.
      now: (deps.now ?? (() => new Date()))(),
    });
    return afterWrite(inTx, { tx, call, job, done: "cancel-requested" }, wrote);
  });
  return answered(
    marked,
    "Cancel requested. The attempt running now finishes; it won't be tried again."
  );
}

/**
 * Cancel a job that hasn't finished, as the module note says for each
 * status, and record the person as having cancelled it.
 *
 * @throws {NextlyError} `FORBIDDEN` or `AUTH_REQUIRED` for a caller who may
 *   not manage background jobs, before anything is read; `NOT_FOUND` for no
 *   such job; `CONFLICT` for a recurring sweep, or a job that already
 *   finished.
 */
export function cancelJob(
  deps: JobPersonActionDeps,
  call: JobPersonActionCall
): Promise<JobPersonActionResult> {
  return act(deps, call, async (job, at) => {
    const settled = cancelSettled(deps, job);
    if (settled !== undefined) return settled;
    if (job.state === "pending" && isRunning(job, at)) {
      return requestCancelOf(deps, call, job, at);
    }
    const from = job.state === "failed" ? "failed" : "pending";
    // A cancel already requested of an attempt whose lease has since run out
    // is settled here, not recorded twice: its entry is already in the
    // history, which the write keeps as read.
    const requested = job.cancelRequestedAt !== null;
    const cancelled = await inActionTransaction(
      deps,
      call,
      async (inTx, by, tx) => {
        const wrote = await inTx.cancelNotRunning({
          id: job.id,
          from,
          personActions: requested
            ? job.personActions
            : withPersonAction(job.personActions, "cancel", by, at),
          readPersonActions: job.personActions,
          now: at,
        });
        // The job's run row, where an earlier attempt kept something, is
        // written by the cancel itself (`cancelNotRunning`); this row is the
        // person's, after it.
        return afterWrite(
          inTx,
          { tx, call, job, done: requested ? undefined : "cancelled" },
          wrote
        );
      }
    );
    // Changed between the read and the write (claimed, finished, or acted on
    // by someone else): read it again and decide anew.
    if (cancelled === null) return null;
    // Only a job that failed for good has an alert: a failed one, one a
    // person retried after it did, or a Stuck one that was reported. Fixed
    // once the cancel has landed.
    if (
      from === "failed" ||
      wasRetried(job.personActions) ||
      job.alertedAt != null
    ) {
      await deps.alerts.cancelled(job);
    }
    return answered(
      cancelled,
      "Job cancelled. It is kept as Cancelled until it is pruned."
    );
  });
}
