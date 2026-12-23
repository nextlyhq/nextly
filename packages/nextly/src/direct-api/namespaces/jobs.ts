/**
 * Direct API `nextly.jobs.*` namespace — scheduling work for later.
 *
 * The queue side of the jobs domain, and only that. `defineJob` declares what a
 * job type DOES and the runner performs it; this is how anything asks for one to
 * happen — from a hook, a route, a plugin, or a script.
 *
 * `retry` and `cancel` are a person's actions on one job. They call the rule
 * in the jobs domain (`job-person-actions`), the same one the REST routes
 * call, which decides what each does and refuses a checked caller without
 * `manage-background-jobs` before anything is read.
 *
 * Thin on purpose. `JobsRepository` already owns the insert, the dedupe
 * resolution and the portable length limits, and a facade that re-derived any of
 * that would be a second answer to a question the repository has already
 * answered. What this adds is reach: the repository is a class somebody must
 * construct with an adapter, and this is the one line a caller can write without
 * knowing that.
 *
 * @module direct-api/namespaces/jobs
 */

import type { JobListRow } from "../../api/jobs-list-types";
import { container } from "../../di/container";
import type { JobsRepository } from "../../domains/jobs/jobs-repository";
import { NextlyError } from "../../errors/nextly-error";
import type {
  JobActionArgs,
  JobSlug,
  QueueJobArgs,
  QueueJobResult,
} from "../types/jobs";
import type { MutationResult } from "../types/shared";

import type { NextlyContext } from "./context";
import { checkedCaller, directApiActor } from "./helpers";

/**
 * The queue alone: what a plugin's `ctx.services.jobs` offers too. A person's
 * Retry and Cancel are not in it, since a plugin acts as the site's trusted
 * code and could otherwise cancel any job.
 */
export interface JobsQueueNamespace {
  /**
   * Queue a job.
   *
   * Returns once the row is committed, not once the work is done — that is the
   * whole point. The row survives a restart, so a queued job outlives the
   * request that queued it.
   *
   * Queueing does NOT run anything. A trigger drains the queue: the
   * `/api/jobs/run` route on a schedule, or a manual call. A job queued with
   * nothing draining stays queued.
   */
  queue<TTask extends JobSlug>(
    args: QueueJobArgs<TTask>
  ): Promise<QueueJobResult>;
}

/**
 * `nextly.jobs.*` — schedule work to run later, as somebody, reliably, and act
 * on one job as a person.
 */
export interface JobsNamespace extends JobsQueueNamespace {
  /**
   * @experimental Queue a failed job again, as a person: the same job (same
   * id, input and run-as person) with a fresh set of attempts, due at once.
   * Refused when its run-as person is deleted or deactivated, for a job that
   * is not failed, and for one of the site's recurring sweeps; a repeat of a
   * Retry that already took effect changes nothing. Answers the job as the jobs list shows it.
   */
  retry(args: JobActionArgs): Promise<MutationResult<JobListRow>>;
  /**
   * @experimental Cancel a job that hasn't finished, as a person. A waiting,
   * retrying or failed job ends as `cancelled`; a running one finishes its
   * attempt and is not tried again (a failure then ends it as `cancelled`).
   * Refused for one of the site's recurring sweeps, which every pass queues
   * again, and for a job that already finished. Answers the job as the jobs
   * list shows it.
   */
  cancel(args: JobActionArgs): Promise<MutationResult<JobListRow>>;
}

/**
 * The repository, resolved from the container rather than constructed here.
 *
 * The registration owns a single instance; building a second one per call would
 * work — it is stateless over the adapter — but it would also be a second place
 * that decides what a repository is built from, and the first divergence would
 * be silent.
 */
function repository(): JobsRepository {
  if (!container.has("jobsRepository")) {
    // The public message stays the uniform internal-error sentence every other
    // 500 ships; the reason an operator needs goes to the log, which is where
    // this package puts diagnostics rather than in a body a client reads.
    throw NextlyError.internal({
      logContext: { reason: "jobs-repository-unregistered" },
    });
  }
  return container.get<JobsRepository>("jobsRepository");
}

/**
 * Run a person action as this call: its caller judged by the rule (`null`
 * for a trusted call), its actor recorded on the job.
 *
 * The rule and its row mapping are imported when a person acts, not with the
 * namespace: they bring the access decision's whole graph, which queueing a
 * job (what nearly every caller of this namespace does) never needs.
 */
async function personAction(
  ctx: NextlyContext,
  args: JobActionArgs,
  action: "retryJob" | "cancelJob"
): Promise<MutationResult<JobListRow>> {
  // Read before anything else, so a checked call naming nobody is refused
  // before the job is looked at.
  const caller = checkedCaller(ctx.defaultConfig, args);
  const rule = await import("../../domains/jobs/job-person-actions");
  const { toJobListRow } = await import("../../domains/jobs/job-list-row");
  const deps = rule.installedJobPersonActionDeps();
  const { message, job } = await rule[action](deps, {
    id: args.id,
    caller,
    actor: directApiActor(ctx.defaultConfig, args),
  });
  return { message, item: toJobListRow(job, new Date(), deps.registry) };
}

export function createJobsNamespace(ctx: NextlyContext): JobsNamespace {
  return {
    ...createJobsQueueNamespace(),
    retry: args => personAction(ctx, args, "retryJob"),
    cancel: args => personAction(ctx, args, "cancelJob"),
  };
}

/** The queue alone, for a plugin's `ctx.services.jobs`. */
export function createJobsQueueNamespace(): JobsQueueNamespace {
  return {
    async queue<TTask extends JobSlug>(
      args: QueueJobArgs<TTask>
    ): Promise<QueueJobResult> {
      const { id, deduped } = await repository().enqueue({
        slug: args.task,
        input: args.input ?? null,
        // `undefined` and `null` mean the same thing to a caller — "no delay" —
        // and the row stores one of them. Normalised here so the storage layer
        // is never asked to interpret an absent field.
        runAt: args.runAt ?? null,
        runAsUserId: args.runAs ?? null,
        dedupeKey: args.dedupeKey ?? null,
        now: new Date(),
      });
      return { id, deduped };
    },
  };
}
