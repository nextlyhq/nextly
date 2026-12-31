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
  APPROVAL_RUN_INTERRUPTED,
  failedEnd,
  itemResultOf,
  itemRunnerFor,
  type ItemRunner,
  standingEnd,
  startedResult,
  stoppedEnd,
  wentOn,
  type ApprovedRunDeps,
} from "./run-approved";
import type { ApprovalItemResult, ApprovalRequestRow } from "./types";

/** The run kind's name, as its runs are recorded. */
const APPROVAL_RUN_KIND = "approvals.run";

/**
 * The code a request ends with when its data run reaches an item that runs
 * only while its approval is answered on the page: one that hands a secret
 * over, or a page-only operation. A data run has no page to answer, so the
 * item never runs there.
 *
 * @experimental
 */
export const APPROVAL_PAGE_ONLY_IN_DATA_RUN = "APPROVAL_PAGE_ONLY_IN_DATA_RUN";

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
    // How the request ended, in one word, and how many of its items ran:
    // nothing of what they changed, so whoever follows the run may read it.
    mayRead: () => Promise.resolve(true),
    async step({ input, position }) {
      const deps = await depsOf();
      const finish = async (end: ApprovalRunEnd) =>
        ended(
          position.next,
          (await deps.requests.finish(input.requestId, end)).state
        );
      const request = await deps.requests.get(input.requestId);
      if (request === null || request.state !== "running") {
        return ended(position.next, request?.state ?? "gone");
      }
      return (
        (await settledAt(request, position.next, finish)) ??
        runItem(deps, request, position.next, finish)
      );
    },
  });
}

/** How a step's request is ended, as the step answers it. */
type Finish = (
  end: ApprovalRunEnd
) => Promise<RunStepOutcome<ApprovalRunPosition>>;

/**
 * The step at item `next` where the request already says how it went, with
 * nothing to run: started by a step that never saved how it ended (failed,
 * never run again), ran by a step whose position was never recorded (its
 * outcome stands, and the run goes on from it), or past the plan's last item.
 * Undefined where the item is still to run.
 */
function settledAt(
  request: ApprovalRequestRow,
  next: number,
  finish: Finish
):
  | Promise<RunStepOutcome<ApprovalRunPosition>>
  | RunStepOutcome<ApprovalRunPosition>
  | undefined {
  const results = (request.result ?? []).slice(0, next);
  const saved = request.result?.[next];
  if (saved?.status === "running") {
    return finish({
      state: "failed",
      result: results,
      errorCode: APPROVAL_RUN_INTERRUPTED,
    });
  }
  if (saved !== undefined) {
    return afterItem(request, [...results, saved], next, finish);
  }
  if (request.items[next] === undefined) {
    return finish({ state: "ran", result: results, errorCode: null });
  }
  return undefined;
}

/**
 * What item `next` of `request` meets before it starts: the end of the
 * request, or the runner to run it with. Its caller must still stand, and the
 * first step checks every item against its plan. A check that cannot be made
 * (the caller cannot be read, the operations cannot be listed) ends the
 * request failed with what ran before this item: none of it has run, and left
 * running behind a failed data run, the request would read as approved.
 */
async function beforeItem(
  deps: ApprovedRunDeps,
  request: ApprovalRequestRow,
  next: number,
  results: readonly ApprovalItemResult[]
): Promise<{ readonly end: ApprovalRunEnd } | { readonly runner: ItemRunner }> {
  try {
    if (await runsOnlyFromPage(deps, request)) {
      return {
        end: {
          state: "failed",
          result: [...results],
          errorCode: APPROVAL_PAGE_ONLY_IN_DATA_RUN,
        },
      };
    }
    const fallen = await standingEnd(deps, request, results);
    if (fallen !== null) return { end: fallen };
    const runner = await itemRunnerFor(deps, request, "data-run");
    const stale = next === 0 ? await runner.check() : null;
    return stale === null ? { runner } : { end: stale };
  } catch (error) {
    return { end: failedEnd(results, error) };
  }
}

/**
 * Whether any of `request`'s items runs only while its approval is answered
 * on the page: one marked as handing a secret over, or one whose operation
 * the site lists as page-only now. Asked before an item starts, so a request
 * that reached a data run however it was stored runs none of it there; the
 * run path refuses such an item too.
 */
async function runsOnlyFromPage(
  deps: Pick<ApprovedRunDeps, "operations">,
  request: ApprovalRequestRow
): Promise<boolean> {
  if (request.items.some(item => item.handsOver === true)) return true;
  const list = await deps.operations();
  return request.items.some(
    item => list.byId(item.operation)?.pageOnly === true
  );
}

/**
 * Run item `next` of `request`, once: its caller must still stand (a pass
 * revoked or its sign-in signed out between steps ends the request, as before
 * the first), the first step checks every item against its plan, and the item
 * is marked started on the request before it runs.
 */
async function runItem(
  deps: ApprovedRunDeps,
  request: ApprovalRequestRow,
  next: number,
  finish: Finish
): Promise<RunStepOutcome<ApprovalRunPosition>> {
  const { requests } = deps;
  const item = request.items[next];
  const results = (request.result ?? []).slice(0, next);
  const before = await beforeItem(deps, request, next, results);
  if ("end" in before) return finish(before.end);
  const { runner } = before;
  const started = [...results, startedResult(item)];
  if (!(await requests.saveResults(request, started))) {
    throw NextlyError.conflict({
      reason: "state",
      message: "The approval request changed while its run took a step.",
      logContext: { requestId: request.id, next },
    });
  }
  const outcome = await runner.run(item);
  const done = [...results, itemResultOf(item, outcome)];
  if (wentOn(outcome) && next + 1 < request.items.length) {
    const fresh = await requests.get(request.id);
    if (fresh !== null) await requests.saveResults(fresh, done);
  }
  return afterItem(request, done, next, finish);
}

/**
 * The step after item `next` ended with the last of `done`: the request ends
 * where the item stopped it or was the plan's last, and otherwise the run
 * goes on to the next item.
 */
function afterItem(
  request: Pick<ApprovalRequestRow, "items">,
  done: readonly ApprovalItemResult[],
  next: number,
  finish: Finish
):
  | Promise<RunStepOutcome<ApprovalRunPosition>>
  | RunStepOutcome<ApprovalRunPosition> {
  const last = done.at(-1);
  if (last !== undefined && !wentOn(last)) return finish(stoppedEnd(done));
  if (next + 1 >= request.items.length) {
    return finish({ state: "ran", result: done, errorCode: null });
  }
  return {
    position: { next: next + 1 },
    stage: "running",
    counts: countsOf(next + 1, request.items.length),
  };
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
    get(id: string): Promise<{ state: string } | null>;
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
      // Only a run still waiting for approval moves, so a release taken again,
      // after one a failure left part-way, lets the run go once.
      const run = await runs().get(runId);
      if (run?.state !== "waiting_for_approval") return;
      await runs().resume(runId);
    },
    async cancel(runId) {
      await runs().cancel(runId);
    },
    async stateOf(runId) {
      return (await runs().get(runId))?.state ?? null;
    },
  };
}
