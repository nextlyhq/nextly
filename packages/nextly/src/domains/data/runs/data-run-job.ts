/**
 * The jobs runner's side of a data run: one job type, `nextly:data-run`,
 * whose every job is one pass over one run.
 *
 * A pass takes the run's steps until the jobs runner's pass deadline is near
 * (see `run-steps`), then, if the run has work left, queues the next pass.
 * So a run of any length finishes across many short passes, each inside the
 * host's time limit, and while other jobs are due it takes part of a pass
 * rather than all of it (`JobDefinition.sharesPass`).
 *
 * A pass that dies (a timeout, a crash, a redeploy) leaves its job leased.
 * The jobs runner takes the job again once the lease lapses, and the pass
 * starts from the run's stored position: the step it was in committed
 * nothing, so it is redone whole, and every step before it is not redone.
 *
 * ## One pass at a time
 *
 * The run records the pass that holds it, as one execution of its job
 * (`passRunner`): the job, the generation a person's Retry starts (when the
 * latest Retry was made), and the attempt within it. The jobs runner keeps a
 * job's id across attempts and may start a second attempt while the first,
 * gone quiet, is still running; a Retry starts the attempt count again, so
 * the attempt alone does not tell two executions apart.
 *
 * - An attempt first reads the job's own row. One that is no longer the job's
 *   current attempt does nothing: the newer attempt holds the job, and takes
 *   the run.
 * - A pass takes the run over only from an older execution of its own job,
 *   or from the hand-over to its job; never from a newer one, and never from
 *   another job's. So an execution that went quiet cannot take the run back
 *   from the one that replaced it, before or after a Retry.
 * - A pass queues the next one and hands the run to it (by the job's id, for
 *   whichever execution of it comes) in ONE transaction, so either both
 *   happen or neither does. A pass run again after that finds the run handed
 *   on and leaves it. Where a step put the run off, that transaction is the
 *   step's own, so the wait is kept wherever the step is.
 *
 * A pass whose job runs out of attempts leaves the run with no pass to come.
 * A person's Retry of that job takes the run up again, and once the run's
 * hold lapses (`run-hold`) it can also be cancelled or resumed.
 *
 * @module domains/data/runs/data-run-job
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import { NextlyError } from "../../../errors";
import { getNextlyLogger } from "../../../observability/logger";
import type { ActivityLogService } from "../../../services/dashboard/activity-log-service";
import { failureCode } from "../../audit/failure-code";
import { readPersonActions } from "../../jobs/job-person-action-record";
import { defineJob, type JobDefinition } from "../../jobs/job-registry";
import { enqueueInTransaction } from "../../jobs/jobs-repository";
import { JOBS_TABLE } from "../../jobs/jobs-table";

import { liveRunAsReads, runAsResolver, type RunAsResolver } from "./run-as";
import { startedWithOf } from "./run-credential";
import { NO_HELD_EFFECTS, type RunHeldEffects } from "./run-held-effects";
import type { RunKindRegistry } from "./run-kinds";
import { runSteps, type RunRunner, type StarterFellCause } from "./run-steps";
import {
  RunsRepository,
  type DataRunRow,
  type RunsDatabase,
} from "./runs-repository";

/** The job type every data run pass runs as. In core's reserved namespace. */
export const DATA_RUN_JOB_SLUG = "nextly:data-run";

/**
 * How long a pass that met a run kind this instance does not know waits
 * before the next pass tries again: long enough for a rolling deploy to move
 * on, short enough that the run barely notices.
 */
export const UNKNOWN_KIND_RETRY_MS = 60_000;

/**
 * How long a pass that couldn't tell whether its run's starter still stands
 * waits before the next asks again: long enough for a busy database to catch
 * up, well inside the run's hold.
 */
const STARTER_UNCHECKED_RETRY_MS = 60_000;

/** How long a pass on a database that isn't migrated yet waits before the next looks again. */
const NOT_MIGRATED_RETRY_MS = 60_000;

/** A pass's input, as stored on its job. */
const passInput = z.object({ runId: z.string().min(1) });

/** One execution of a pass's job: the generation a Retry starts, and the attempt. */
interface PassExecution {
  /** When the job's latest Retry was made, in ms; 0 before any Retry. */
  generation: number;
  attempt: number;
}

/** Whether `a` came before `b`: an earlier generation, or an earlier attempt in it. */
function earlier(a: PassExecution, b: PassExecution): boolean {
  return a.generation !== b.generation
    ? a.generation < b.generation
    : a.attempt < b.attempt;
}

/**
 * A pass as a run's holder: `<job id>#<generation>.<attempt>`, unique to one
 * execution of the job. It takes a run over from the hand-over to its job
 * (the bare job id) and from an older execution of its job, and from nothing
 * else.
 */
export function passRunner(jobId: string, execution: PassExecution): RunRunner {
  const prefix = `${jobId}#`;
  return {
    id: `${prefix}${execution.generation}.${execution.attempt}`,
    mayTakeOver: holder => {
      if (holder === jobId) return true;
      if (!holder.startsWith(prefix)) return false;
      const [generation, attempt] = holder.slice(prefix.length).split(".");
      const held = { generation: Number(generation), attempt: Number(attempt) };
      return (
        Number.isInteger(held.generation) &&
        Number.isInteger(held.attempt) &&
        earlier(held, execution)
      );
    },
  };
}

/**
 * The pass job a run waits on, from the holder its record names: the job a
 * queued or between-passes run was handed to (the bare job id), or the job
 * whose execution holds it (`<job id>#<generation>.<attempt>`, see
 * {@link passRunner}); `null` when no pass holds or was handed it. Kept
 * beside `passRunner`, the one place the holder's spelling is made.
 */
export function passJobOf(holder: string | null): string | null {
  if (holder === null || holder === "") return null;
  const mark = holder.indexOf("#");
  return mark === -1 ? holder : holder.slice(0, mark);
}

/**
 * Whether `holder` is a run handed to a pass that has not taken it up yet
 * (the bare job id), rather than an execution of one holding it while it
 * takes a step. Such a run has no step in flight: the pass takes it over by
 * a write fenced on this holder, so anything else fenced on it lands first
 * or not at all.
 */
export function handedToPass(holder: string | null): boolean {
  return holder !== null && holder !== "" && !holder.includes("#");
}

/**
 * The job's current execution, as its row says: the attempt the jobs runner
 * wrote before starting the handler (a newer attempt moves it on; a person's
 * Retry starts it again at 1), and the generation that Retry started. `null`
 * when the job has no row.
 */
async function currentExecution(
  db: Pick<RunsDatabase, "select">,
  jobId: string
): Promise<PassExecution | null> {
  const rows = await db.select<{
    attemptCount: number | string;
    personActions: string | null;
  }>(JOBS_TABLE, {
    columns: ["attemptCount", "personActions"],
    where: { and: [{ column: "id", op: "=", value: jobId }] },
    limit: 1,
  });
  if (rows.length === 0) return null;
  // The latest Retry, by when it was made: the list keeps the newest few,
  // so its length is not a count, but the latest time only grows.
  const retried = readPersonActions(rows[0].personActions)
    .filter(entry => entry.action === "retry")
    .at(-1);
  return {
    generation: retried === undefined ? 0 : Date.parse(retried.at) || 0,
    attempt: Number(rows[0].attemptCount),
  };
}

export interface DataRunJobDeps {
  /** The database, asked for when a pass runs. */
  db: () => RunsDatabase;
  kinds: RunKindRegistry;
  heldEffects?: RunHeldEffects;
  /**
   * Judges the starter of a run a person started, once a pass, and rebuilds
   * them for each step of a kind that runs as them. Absent, the site's own:
   * its users, its credentials and keys and its access decision, read on the
   * pass's database.
   */
  runAs?: RunAsResolver;
  /**
   * The Activity log of the installation the runs are kept in, which a run
   * stopped for its starter is explained in. Absent, the process's own.
   */
  activityLog?: ActivityLogService;
  /** Overrides for tests; see `run-steps`. */
  stepBudgetMs?: number;
  marginMs?: number;
  /**
   * The clock steps are timed on. The pass deadline the jobs runner hands
   * over is read on the jobs runner's clock, so a test giving that one a
   * test clock gives this the same one.
   */
  now?: () => Date;
}

export function createDataRunJob(
  deps: DataRunJobDeps
): JobDefinition<{ runId: string }> {
  const job = defineJob<{ runId: string }>({
    slug: DATA_RUN_JOB_SLUG,
    handler: async (stored, context) => {
      const now = deps.now ?? (() => new Date());
      // Parsed at the boundary: a job's input is whatever its row holds.
      const { runId } = passInput.parse(stored);
      const db = deps.db();
      // An attempt the jobs runner has moved past (it went quiet, and a newer
      // one started) does nothing: the newer one holds the job, and the run.
      const execution = await currentExecution(db, context.jobId);
      if (execution === null || execution.attempt !== context.attempt) return;
      const runner = passRunner(context.jobId, execution);
      const from = { holder: runner.id, job: context.jobId };
      const pass = runSteps(
        {
          store: new RunsRepository(db),
          kinds: deps.kinds,
          heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
          runAs: deps.runAs ?? runAsResolver(liveRunAsReads(db)),
          passLater: (tx, id, dueAt) =>
            handToNextPass(tx, new RunsRepository(db), {
              runId: id,
              from,
              at: now(),
              runAt: dueAt,
              waitsUntil: dueAt,
            }),
          onStarterFell: (run, cause) =>
            recordStarterFell(run, cause, deps.activityLog),
          onStarterUnchecked: warnStarterUnchecked,
          now,
        },
        {
          runId,
          runner,
          deadline: context.deadline,
          stepBudgetMs: deps.stepBudgetMs,
          marginMs: deps.marginMs,
        }
      );
      const result = await pass.catch(async (error: unknown) => {
        // Tried again later, as below: attempts spent before `nextly migrate`
        // has run would leave the run with no pass once it has.
        const later = new Date(now().getTime() + NOT_MIGRATED_RETRY_MS);
        if (
          !isNotMigrated(error) ||
          !(await passOnUnread(db, { runId, runner, from, now, later }))
        ) {
          throw error;
        }
        warnNotMigrated(runId, error);
        return null;
      });
      if (result === null) return;
      if (result.outcome === "more") {
        await queueNextPass(db, { runId, from, now, runAt: null });
      } else if (result.outcome === "no_kind") {
        // Tried again later rather than thrown: a throw is charged to this
        // job's attempts, which a rolling deploy can use up before an
        // instance that knows the kind takes a turn, leaving the run with no
        // pass at all. A cancel asked for meanwhile is honoured by the next
        // pass, kind or no kind. The retry comes well within the run's hold,
        // so the hold runs from now: a pass that never comes shows by it.
        const later = new Date(now().getTime() + UNKNOWN_KIND_RETRY_MS);
        await queueNextPass(db, { runId, from, now, runAt: later });
      } else if (result.outcome === "unchecked") {
        // Tried again later, for the same reason: attempts spent on a busy
        // database would leave a run whose starter still stands with no pass.
        const later = new Date(now().getTime() + STARTER_UNCHECKED_RETRY_MS);
        await queueNextPass(db, { runId, from, now, runAt: later });
      }
    },
  });
  // A run goes on for as long as its pass lets it: it leaves the site's other
  // scheduled work its share of every pass (`run-jobs`).
  return { ...job, sharesPass: true };
}

/**
 * Record in the site's Activity log that a run stopped because its starter no
 * longer stands: the site's own act, naming the run, its kind, what kind of
 * credential it was started with and why it stopped, and never the person,
 * whose account may be gone. The run's own words say less, since whoever
 * follows runs reads those. A row that can't be written is logged: the run
 * has stopped whatever becomes of it.
 */
async function recordStarterFell(
  run: DataRunRow,
  cause: StarterFellCause,
  log: ActivityLogService | undefined
): Promise<void> {
  const credential = startedWithOf(run.startedWith)?.credential.kind;
  try {
    // Loaded with the first run that stops so: most never do.
    const { recordSettingsActivity } = await import(
      "../../audit/record-settings-activity"
    );
    await recordSettingsActivity(
      {
        action: "run",
        collection: "operation-runs",
        entityId: run.id,
        entityTitle: run.kind,
        metadata: {
          operation: run.kind,
          outcome: "failed",
          reason: cause,
          ...(credential === undefined ? {} : { credential }),
        },
        bySite: true,
      },
      log === undefined ? {} : { log }
    );
  } catch (error) {
    getNextlyLogger().warn({
      kind: "data-run-stop-not-recorded",
      message:
        "A background run stopped because whoever started it no longer may, and the Activity log could not record it.",
      runId: run.id,
      reason: cause,
      code: failureCode(error),
    });
  }
}

/** Say in the site's log that a pass took no step because its run's starter couldn't be judged. */
function warnStarterUnchecked(run: DataRunRow, error: unknown): void {
  getNextlyLogger().warn({
    kind: "data-run-starter-unchecked",
    message:
      "A background run waits: whether whoever started it still may could not be checked. It is tried again in a minute.",
    runId: run.id,
    code: failureCode(error),
  });
}

/** Whether `error` says the run's row can't be read until `nextly migrate` has run. */
function isNotMigrated(error: unknown): error is NextlyError {
  return NextlyError.is(error) && error.code === "NEXTLY_DATABASE_NOT_MIGRATED";
}

/** Say in the site's log that a pass took no step because the database isn't migrated. */
function warnNotMigrated(runId: string, error: unknown): void {
  getNextlyLogger().warn({
    kind: "data-run-not-migrated",
    message:
      "A background run waits: this site's database has not been migrated for background runs. Run `nextly migrate`; it is tried again in a minute.",
    runId,
    code: failureCode(error),
  });
}

/**
 * Queue the next pass of a run this one couldn't read, and so never took up:
 * handed on from whoever holds it, its hand-over to this pass or an attempt
 * at it that stopped, and only where this pass may take it over from them.
 * False where it may not, or where the run moved meanwhile.
 */
async function passOnUnread(
  db: RunsDatabase,
  pass: {
    runId: string;
    runner: RunRunner;
    /** This pass, as the run's holder and by its job. */
    from: { holder: string; job: string };
    now: () => Date;
    later: Date;
  }
): Promise<boolean> {
  const { runId, runner, from, now, later } = pass;
  const holder = (await new RunsRepository(db).holderOf(runId)) ?? from.holder;
  if (holder !== from.holder && !runner.mayTakeOver(holder)) return false;
  return queueNextPass(db, {
    runId,
    from: { holder, job: from.job },
    now,
    runAt: later,
  });
}

/**
 * Queue the run's next pass and hand the run to it, in the caller's
 * transaction, answering that pass's job. Throws where the run is no longer
 * this pass's to hand on (another pass holds it, or it ended), so the queued
 * pass rolls back with the caller's transaction.
 */
async function handToNextPass(
  tx: TransactionContext,
  repo: RunsRepository,
  pass: {
    runId: string;
    /** This pass, as the run's holder and by its job. */
    from: { holder: string; job: string };
    at: Date;
    runAt: Date | null;
    /** Until when the run itself waits, so its hold runs from then. */
    waitsUntil: Date | null;
  },
  notOurs: () => NextlyError = () => heldElsewhere(pass.runId, pass.from.holder)
): Promise<string> {
  const next = await enqueueInTransaction(tx, {
    slug: DATA_RUN_JOB_SLUG,
    input: { runId: pass.runId },
    runAt: pass.runAt,
    runAsUserId: null,
    now: pass.at,
  });
  const handed = await repo.passOn(
    tx,
    pass.runId,
    pass.from,
    next.id,
    pass.at,
    pass.waitsUntil
  );
  if (!handed) throw notOurs();
  return next.id;
}

/** A pass that would hand on a run another pass holds. */
function heldElsewhere(runId: string, holder: string): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: "The data run is held by another pass.",
    logContext: { runId, pass: holder },
  });
}

/**
 * Queue the run's next pass and hand the run to it, together. When the run
 * is no longer this pass's to hand on (another pass holds it, or it ended),
 * nothing is queued and the answer is false.
 */
async function queueNextPass(
  db: RunsDatabase,
  pass: {
    runId: string;
    /** This pass, as the run's holder and by its job. */
    from: { holder: string; job: string };
    now: () => Date;
    runAt: Date | null;
  }
): Promise<boolean> {
  const { runId, from, runAt } = pass;
  // Thrown inside the transaction only to roll the queued pass back.
  const notOurs = heldElsewhere(runId, from.holder);
  try {
    await db.transaction(tx =>
      handToNextPass(
        tx,
        new RunsRepository(db),
        { runId, from, at: pass.now(), runAt, waitsUntil: null },
        () => notOurs
      )
    );
    return true;
  } catch (error) {
    if (error !== notOurs) throw error;
    return false;
  }
}
