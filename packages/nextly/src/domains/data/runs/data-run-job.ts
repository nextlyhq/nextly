/**
 * The jobs runner's side of a data run: one job type, `nextly:data-run`,
 * whose every job is one pass over one run.
 *
 * A pass takes the run's steps until the jobs runner's pass deadline is near
 * (see `run-steps`), then, if the run has work left, queues the next pass.
 * So a run of any length finishes across many short passes, each inside the
 * host's time limit.
 *
 * A pass that dies (a timeout, a crash, a redeploy) leaves its job leased.
 * The jobs runner takes the job again once the lease lapses, and the pass
 * starts from the run's stored position: the step it was in committed
 * nothing, so it is redone whole, and every step before it is not redone.
 *
 * ## One pass at a time
 *
 * The run records the pass that holds it: the job and the attempt at it
 * (`passRunner`), since the jobs runner keeps a job's id across attempts and
 * may start a second attempt while the first, gone quiet, is still running.
 * A pass queues the next one and hands the run to it (by the job's id, for
 * whichever attempt at it comes) in ONE transaction, so either both happen or
 * neither does. A pass that queued its successor and then died before its
 * own job was marked done is run again by the jobs runner; it finds the run
 * held by the successor and leaves it. A pass that died before that
 * transaction committed queued nothing, and its job's next attempt takes the
 * run over from it.
 *
 * A pass whose job runs out of attempts leaves the run running with no pass
 * to come. Its hold then lapses (`run-hold`), and the run can be cancelled or
 * resumed from where it stopped.
 *
 * @module domains/data/runs/data-run-job
 */

import { z } from "zod";

import { NextlyError } from "../../../errors";
import { defineJob, type JobDefinition } from "../../jobs/job-registry";
import { enqueueInTransaction } from "../../jobs/jobs-repository";

import { NO_HELD_EFFECTS, type RunHeldEffects } from "./run-held-effects";
import type { RunKindRegistry } from "./run-kinds";
import { runSteps, type RunRunner } from "./run-steps";
import { RunsRepository, type RunsDatabase } from "./runs-repository";

/** The job type every data run pass runs as. In core's reserved namespace. */
export const DATA_RUN_JOB_SLUG = "nextly:data-run";

/**
 * How long a pass that met a run kind this instance does not know waits
 * before the next pass tries again: long enough for a rolling deploy to move
 * on, short enough that the run barely notices.
 */
export const UNKNOWN_KIND_RETRY_MS = 60_000;

/** A pass's input, as stored on its job. */
const passInput = z.object({ runId: z.string().min(1) });

/**
 * A pass as a run's holder: `<job id>#<attempt>`, unique to one attempt.
 *
 * It takes a running run over from the hand-over to its own job (the bare
 * job id), and from an earlier attempt at its own job: the jobs runner
 * starts another attempt only once the one before stopped renewing its
 * lease. From a later attempt at its own job it takes the run over only once
 * that one's hold has lapsed, so an attempt that went quiet before reading
 * the run cannot take it back from the attempt that replaced it.
 */
export function passRunner(jobId: string, attempt: number): RunRunner {
  const prefix = `${jobId}#`;
  return {
    id: `${prefix}${attempt}`,
    mayTakeOver: (holder, holderStopped) => {
      if (holder === jobId) return true;
      if (!holder.startsWith(prefix)) return false;
      const held = Number(holder.slice(prefix.length));
      return Number.isInteger(held) && (held < attempt || holderStopped);
    },
  };
}

export interface DataRunJobDeps {
  /** The database, asked for when a pass runs. */
  db: () => RunsDatabase;
  kinds: RunKindRegistry;
  heldEffects?: RunHeldEffects;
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
  return defineJob<{ runId: string }>({
    slug: DATA_RUN_JOB_SLUG,
    handler: async (stored, context) => {
      const now = deps.now ?? (() => new Date());
      // Parsed at the boundary: a job's input is whatever its row holds.
      const { runId } = passInput.parse(stored);
      const db = deps.db();
      const runner = passRunner(context.jobId, context.attempt);
      const result = await runSteps(
        {
          store: new RunsRepository(db),
          kinds: deps.kinds,
          heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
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
      const from = { holder: runner.id, job: context.jobId };
      if (result.outcome === "more") {
        await queueNextPass(db, { runId, from, now, runAt: null });
      } else if (result.outcome === "no_kind") {
        // Tried again later rather than thrown: a throw is charged to this
        // job's attempts, which a rolling deploy can use up before an
        // instance that knows the kind takes a turn, leaving the run with no
        // pass at all. A cancel asked for meanwhile is honoured by the next
        // pass, kind or no kind.
        const later = new Date(now().getTime() + UNKNOWN_KIND_RETRY_MS);
        await queueNextPass(db, { runId, from, now, runAt: later });
      }
    },
  });
}

/**
 * Queue the run's next pass and hand the run to it, together. When the run
 * is no longer this pass's to hand on (another pass holds it, or it ended),
 * nothing is queued.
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
): Promise<void> {
  const repo = new RunsRepository(db);
  const at = pass.now();
  // Thrown inside the transaction only to roll the queued pass back.
  const notOurs = NextlyError.conflict({
    reason: "state",
    message: "The data run is held by another pass.",
    logContext: { runId: pass.runId, pass: pass.from.holder },
  });
  try {
    await db.transaction(async tx => {
      const next = await enqueueInTransaction(tx, {
        slug: DATA_RUN_JOB_SLUG,
        input: { runId: pass.runId },
        runAt: pass.runAt,
        runAsUserId: null,
        now: at,
      });
      if (!(await repo.passOn(tx, pass.runId, pass.from, next.id, at))) {
        throw notOurs;
      }
    });
  } catch (error) {
    if (error !== notOurs) throw error;
  }
}
