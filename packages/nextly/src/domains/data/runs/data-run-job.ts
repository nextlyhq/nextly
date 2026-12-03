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
 * The next pass is queued under a key derived from this job's id. A job the
 * jobs runner delivers twice (its delivery is at-least-once) therefore queues
 * one next pass, not two; and if two passes ever ran at once, the step fence
 * lets only one of them save each step.
 *
 * @module domains/data/runs/data-run-job
 */

import { z } from "zod";

import { defineJob, type JobDefinition } from "../../jobs/job-registry";
import type { JobsRepository } from "../../jobs/jobs-repository";

import { NO_HELD_EFFECTS, type RunHeldEffects } from "./run-held-effects";
import type { RunKindRegistry } from "./run-kinds";
import { runSteps } from "./run-steps";
import { RunsRepository, type RunsDatabase } from "./runs-repository";

/** The job type every data run pass runs as. In core's reserved namespace. */
export const DATA_RUN_JOB_SLUG = "nextly:data-run";

/** A pass's input, as stored on its job. */
const passInput = z.object({ runId: z.string().min(1) });

export interface DataRunJobDeps {
  /** The database, asked for when a pass runs. */
  db: () => RunsDatabase;
  /** Where the next pass is queued. */
  jobs: () => Pick<JobsRepository, "enqueue">;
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
      const result = await runSteps(
        {
          store: new RunsRepository(deps.db()),
          kinds: deps.kinds,
          heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
          now,
        },
        {
          runId,
          deadline: context.deadline,
          stepBudgetMs: deps.stepBudgetMs,
          marginMs: deps.marginMs,
        }
      );
      if (result.outcome !== "more") return;
      await deps.jobs().enqueue({
        slug: DATA_RUN_JOB_SLUG,
        input: { runId },
        runAt: null,
        runAsUserId: null,
        dedupeKey: `data-run:${runId}:after:${context.jobId}`,
        now: now(),
      });
    },
  });
}
