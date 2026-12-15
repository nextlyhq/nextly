/**
 * The data run a long approved plan runs in: one item a step, on the site's
 * jobs runner, recorded waiting for approval when the request is made and
 * let go once it is approved.
 *
 * Each item runs at most once. Before a step runs its item it marks the
 * item as started on the request, fenced on the request as read, and saves
 * the item's outcome after; a step taken again after a crash between the
 * two finds its item started with no outcome, and ends the request failed
 * rather than run the item a second time. The first step checks every item
 * against its plan first, as an inline run does (`./run-approved`).
 *
 * @module domains/agent-access/approvals/approval-run-kind
 */
import { NextlyError } from "../../../errors/nextly-error";
import {
  defineRunKind,
  type RunKind,
  type RunStepOutcome,
} from "../../data/runs/run-kinds";

import type { ApprovalLongRuns, ApprovalRunEnd } from "./approval-requests";
import {
  itemResultOf,
  itemRunnerFor,
  stoppedEnd,
  wentOn,
  type ApprovedRunDeps,
} from "./run-approved";

/** The run kind's name, as its runs are recorded. */
export const APPROVAL_RUN_KIND = "approvals.run";

type ApprovalRunInput = { requestId: string };
type ApprovalRunPosition = { next: number };

/** The run's counts: items run of the plan's. */
function countsOf(done: number, total: number | null) {
  return { operations: { done, total } };
}

/** A step that ends the run, with how the request ended. */
function ended(
  next: number,
  state: string
): RunStepOutcome<ApprovalRunPosition> {
  return {
    position: { next },
    stage: state,
    counts: countsOf(next, null),
    finished: { result: { state } },
  };
}

/**
 * The run kind, over the runner's dependencies as the jobs runner finds
 * them when a step runs.
 *
 * @experimental
 */
export function approvalRunKind(
  depsOf: () => Promise<ApprovedRunDeps>
): RunKind<ApprovalRunInput, ApprovalRunPosition> {
  return defineRunKind<ApprovalRunInput, ApprovalRunPosition>({
    kind: APPROVAL_RUN_KIND,
    start: () =>
      Promise.resolve({
        position: { next: 0 },
        stage: "waiting for approval",
        counts: countsOf(0, null),
      }),
    async step({ input, position }) {
      const deps = await depsOf();
      const { requests } = deps;
      const finish = async (end: ApprovalRunEnd) =>
        ended(
          position.next,
          (await requests.finish(input.requestId, end)).state
        );
      const request = await requests.get(input.requestId);
      if (request === null || request.state !== "running") {
        return ended(position.next, request?.state ?? "gone");
      }
      const { next } = position;
      const results = (request.result ?? []).slice(0, next);
      if (request.result?.[next]?.status === "running") {
        // Started by a step that never saved how it ended: never again.
        return finish({
          state: "failed",
          result: results,
          errorCode: "APPROVAL_RUN_INTERRUPTED",
        });
      }
      const item = request.items[next];
      if (item === undefined) {
        return finish({ state: "ran", result: results, errorCode: null });
      }
      const runner = await itemRunnerFor(deps, request);
      if (next === 0) {
        const stale = await runner.check();
        if (stale !== null) return finish(stale);
      }
      const started = [
        ...results,
        { operation: item.operation, status: "running", exitCode: 0 },
      ];
      if (!(await requests.saveResults(request, started))) {
        throw NextlyError.conflict({
          reason: "state",
          message: "The approval request changed while its run took a step.",
          logContext: { requestId: request.id, next },
        });
      }
      const outcome = await runner.run(item);
      const done = [...results, itemResultOf(item, outcome)];
      if (!wentOn(outcome)) return finish(stoppedEnd(done));
      if (next + 1 >= request.items.length) {
        return finish({ state: "ran", result: done, errorCode: null });
      }
      const fresh = await requests.get(request.id);
      if (fresh !== null) await requests.saveResults(fresh, done);
      return {
        position: { next: next + 1 },
        stage: "running",
        counts: countsOf(next + 1, request.items.length),
      };
    },
  });
}

/**
 * Long plans' data runs, on the site's run record.
 *
 * @experimental
 */
export function approvalLongRuns(
  runs: () => {
    start(request: {
      kind: string;
      input: ApprovalRunInput;
      waitForApproval: boolean;
    }): Promise<{ id: string }>;
    resume(id: string): Promise<unknown>;
    cancel(id: string): Promise<unknown>;
  }
): ApprovalLongRuns {
  return {
    async startWaiting(requestId) {
      const run = await runs().start({
        kind: APPROVAL_RUN_KIND,
        input: { requestId },
        waitForApproval: true,
      });
      return run.id;
    },
    async release(runId) {
      await runs().resume(runId);
    },
    async cancel(runId) {
      await runs().cancel(runId);
    },
  };
}
