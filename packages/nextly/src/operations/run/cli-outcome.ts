/**
 * How a run of a built command ends as the command line writes it: the pieces every way a run may
 * go (`./cli`, `./cli-this-machine`, `./cli-saved-site`) shares.
 *
 * @module operations/run/cli-outcome
 * @experimental
 */
import { runDatabaseTarget } from "../../cli/environment";
import {
  backgroundRunCancelled,
  backgroundRunFailed,
  backgroundRunStopped,
} from "../../cli/errors/areas/operations";
import {
  type DocumentActor,
  type DocumentJob,
  type DocumentPlan,
  type DocumentTarget,
  documentTargetOf,
  type RunOutcome,
} from "../../cli/render/json-document";
import { DETACHED_EXIT_CODE } from "../../cli/render/wait";
import type { ThisDatabaseEnvironment } from "../../domains/environments/this-database";
import { JOBS_OPERATION_IDS } from "../core/jobs";
import type { Door, OperationDefinition, OperationPlan } from "../definition";
import type { FollowEnd } from "../long/follow";
import { type OperationJob, progressFraction } from "../long/job";

import {
  type OperationRunOutcome,
  type OperationRunStatus,
  RUN_EXIT_CODES,
} from "./request";

/** A run that ends before anything is read: its exit code and the refusal that ends it. */
export function endedEarly(
  door: Door,
  exitCode: number,
  error: unknown
): RunOutcome<unknown> {
  return {
    exitCode,
    result: null,
    errors: [error],
    target: documentTargetOf(
      door,
      door === "site" ? undefined : runDatabaseTarget()
    ),
  };
}

/**
 * What a run shows of its plan, in its text and its document: the plan the run path made here, or
 * the one a saved site's door answered with, which carries no more than this.
 */
export type ShownPlan = Pick<
  OperationPlan,
  "id" | "fingerprint" | "level" | "steps" | "triggers"
>;

/** A plan as the JSON document carries it. */
export function documentPlanOf(plan: ShownPlan): DocumentPlan {
  return {
    id: plan.id,
    fingerprint: plan.fingerprint,
    level: plan.level,
    steps: plan.steps,
  };
}

/** A background run as the JSON document carries it: its ID, its state and how far along it is. */
export function documentJobOf(
  job: Pick<OperationJob, "id" | "state" | "progress">
): DocumentJob {
  return { id: job.id, state: job.state, progress: progressFraction(job) };
}

/** What a run of a built command answered: the run path's outcome, and how following its run ended. */
export interface Asked {
  readonly outcome: OperationRunOutcome;
  readonly followed?: FollowEnd;
}

/**
 * How a command that waited for a background run ends, from how following it ended: as the run
 * did (done 0; failed or cancelled 1; paused 1; waiting for approval 5), or with 130 where the
 * person stopped waiting. `resumed` says the command was `jobs resume`, whose result is the run
 * itself; a long operation's is its own output, once its run is done.
 */
function followedEnding(
  followed: FollowEnd,
  resumed: boolean
): Pick<RunOutcome<unknown>, "exitCode" | "result" | "errors"> {
  const { job } = followed;
  const result = resumed ? job : job.state === "done" ? job.result : null;
  if (followed.kind === "detached") {
    return { exitCode: DETACHED_EXIT_CODE, result: null, errors: [] };
  }
  switch (job.state) {
    case "done":
      return { exitCode: RUN_EXIT_CODES.done, result, errors: [] };
    case "failed":
      return {
        exitCode: RUN_EXIT_CODES.failed,
        result,
        errors: [
          backgroundRunFailed(
            job.id,
            job.failure?.message ?? "the run failed at a step"
          ),
        ],
      };
    case "cancelled":
      return {
        exitCode: RUN_EXIT_CODES.failed,
        result,
        errors: [backgroundRunCancelled(job.id)],
      };
    case "waiting_for_approval":
      return {
        exitCode: RUN_EXIT_CODES.held,
        result,
        errors: [backgroundRunStopped(job.id, "waiting_for_approval")],
      };
    default:
      return {
        exitCode: RUN_EXIT_CODES.failed,
        result,
        errors: [backgroundRunStopped(job.id, "paused")],
      };
  }
}

/** Whether a run that ended so has a result: one that is done, or a dry run, what it would answer. */
export const hasResult = (status: OperationRunStatus): boolean =>
  status === "done" || status === "planned";

/**
 * The run path's outcome as the command line writes it, ended as its followed run did where it
 * waited, with what the run knows of the site's environment.
 */
export function renderedOutcome(
  asked: Asked,
  target: DocumentTarget,
  actor: DocumentActor,
  operation: Pick<OperationDefinition, "id">,
  site?: ThisDatabaseEnvironment
): RunOutcome<unknown> {
  const { outcome, followed } = asked;
  const job = followed?.job ?? outcome.job;
  const ending =
    followed === undefined
      ? {
          exitCode: outcome.exitCode,
          result: hasResult(outcome.status) ? outcome.result : null,
          errors: outcome.error === undefined ? [] : [outcome.error],
        }
      : followedEnding(followed, operation.id === JOBS_OPERATION_IDS.resume);
  return {
    ...ending,
    target,
    actor,
    ...(site === undefined
      ? {}
      : { environment: site.environment, held: site.held }),
    ...(outcome.plan === undefined
      ? {}
      : { plan: documentPlanOf(outcome.plan) }),
    ...(outcome.approval === undefined
      ? {}
      : { approval: { ...outcome.approval } }),
    ...(job === undefined ? {} : { job: documentJobOf(job) }),
    ...(outcome.page === undefined ? {} : { page: { ...outcome.page } }),
  };
}

/** The run's target as the document names it: `door`, and the database this run reads. */
export function runTarget(door: Door): DocumentTarget {
  return documentTargetOf(door, runDatabaseTarget());
}

/** The lines a plan shows as text: its ID and level, what it would do and what it sets off. */
export function planLines(plan: ShownPlan): string[] {
  const triggers = plan.triggers.map(
    trigger =>
      `  Sets off: ${trigger.kind}${trigger.count === undefined ? "" : ` (${trigger.count})`}${trigger.detail === undefined ? "" : `: ${trigger.detail}`}`
  );
  return [
    `Plan ${plan.id} · level ${plan.level}`,
    ...plan.steps.map(step => `  - ${step}`),
    ...triggers,
  ];
}
