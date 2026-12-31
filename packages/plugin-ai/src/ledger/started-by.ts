import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { AIProviderRunRequest, AIRunStartedBy } from "nextly/ai-contract";

/** How a run started, as the ledger records it: core's own five. */
export type StartedBy = AIRunStartedBy;

/** How a run started, and the bulk job it ran in, when it ran in one. */
export interface RunStart {
  readonly startedBy: StartedBy;
  readonly jobId: string | null;
}

/**
 * How the run `request` asks for started, as core recorded it: the admin, the
 * command line, an agent, a bulk job and its id, or the API. The one place
 * the ledger reads it; core has already kept only the claims it can stand
 * behind.
 *
 * Attribution only: no permission, budget or limit reads it, so how a run
 * says it started never changes what it may do.
 */
export function startedByOf(
  request: Pick<AIProviderRunRequest, "startedBy" | "jobId">
): RunStart {
  return { startedBy: request.startedBy, jobId: request.jobId };
}

/**
 * How each run in flight started, by the object its steps share for that run
 * alone (the pipeline's step dependencies, made afresh for every run). The
 * permissions step sees the run's request and notes it here; the usage step,
 * handed only the run's record, reads it back. Held weakly, so a run's entry
 * goes with the run.
 */
const runStarts = new WeakMap<object, RunStart>();

/** Notes how the run sharing `perRun` started, from its `request`. */
export function noteRunStart(
  perRun: object,
  request: Pick<AIProviderRunRequest, "startedBy" | "jobId">
): void {
  runStarts.set(perRun, startedByOf(request));
}

/**
 * How the run sharing `perRun` started, as {@link noteRunStart} noted it.
 * Every run the ledger records was admitted, and every admitted run passed
 * the permissions step that notes it, so a run with no note is refused as a fault
 * rather than recorded under a guess.
 */
export function runStartOf(perRun: object): RunStart {
  const start = runStarts.get(perRun);
  if (start === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-ledger-run-start-not-noted" },
    });
  }
  return start;
}
