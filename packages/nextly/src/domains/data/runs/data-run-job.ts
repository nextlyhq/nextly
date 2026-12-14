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
 * A pass holds the run as its job's id and attempt (see the runs repository).
 * A later attempt of the same job, which the jobs runner gives it only once
 * the earlier one stopped holding the job, takes the run back. A pass queues
 * the next one and hands the run to it in ONE transaction, so either both
 * happen or neither does: a pass that queued its successor and then died
 * before its own job was marked done is run again, finds the run held by the
 * successor, and leaves it.
 *
 * @module domains/data/runs/data-run-job
 */

import { z } from "zod";

import { NextlyError } from "../../../errors";
import { defineJob, type JobDefinition } from "../../jobs/job-registry";
import { enqueueInTransaction } from "../../jobs/jobs-repository";

import { NO_HELD_EFFECTS, type RunHeldEffects } from "./run-held-effects";
import type { RunKindRegistry } from "./run-kinds";
import { runSteps } from "./run-steps";
import {
  RunsRepository,
  type RunHolder,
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

/** A pass's input, as stored on its job. */
const passInput = z.object({ runId: z.string().min(1) });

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
      const result = await runSteps(
        {
          store: new RunsRepository(db),
          kinds: deps.kinds,
          heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
          now,
        },
        {
          runId,
          holder: { runnerId: context.jobId, attempt: context.attempt },
          deadline: context.deadline,
          stepBudgetMs: deps.stepBudgetMs,
          marginMs: deps.marginMs,
        }
      );
      if (result.outcome === "more") {
        await queueNextPass(db, {
          runId,
          from: { runnerId: context.jobId, attempt: context.attempt },
          now,
          runAt: null,
        });
      } else if (result.outcome === "no_kind") {
        // Tried again later rather than thrown: a throw is charged to this
        // job's attempts, which a rolling deploy can use up before an
        // instance that knows the kind takes a turn, leaving the run with no
        // pass at all. A queued run waiting this way is marked as having no
        // runner after a while, so one whose kind is gone for good shows.
        const later = new Date(now().getTime() + UNKNOWN_KIND_RETRY_MS);
        // A queued run nobody holds just gets the later pass; a running one
        // this pass took back is handed to it.
        await queueNextPass(db, {
          runId,
          from: result.held
            ? { runnerId: context.jobId, attempt: context.attempt }
            : null,
          now,
          runAt: later,
        });
      }
    },
  });
}

/**
 * Queue the run's next pass and, when this pass holds the run (`from`), hand
 * the run to it, together. When the run is no longer this pass's to hand on
 * (another holds it, or it ended), nothing is queued.
 */
async function queueNextPass(
  db: RunsDatabase,
  pass: {
    runId: string;
    from: RunHolder | null;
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
    logContext: { runId: pass.runId, pass: pass.from },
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
      if (pass.from === null) return;
      if (!(await repo.passOn(tx, pass.runId, pass.from, next.id, at))) {
        throw notOurs;
      }
    });
  } catch (error) {
    if (error !== notOurs) throw error;
  }
}
