/**
 * The server's run of an approved request: exactly what it holds, once, as
 * its caller.
 *
 * 1. Only an approved request runs, and only for the one caller whose
 *    compare-and-set moves it to running, so a second approval, a retry or
 *    a second instance runs nothing.
 * 2. Its caller must still stand: a pass revoked, its sign-in signed out or
 *    its person deactivated since fails the request before anything runs. A
 *    pass that merely reached its natural end still runs, as the person's
 *    approval confirms it.
 * 3. Each item runs through the one run path, as the caller, through the
 *    door it was asked at, bound to the plan its approval covers (the
 *    fingerprint): a target changed since makes the run path refuse before
 *    anything changes, and the request ends "out of date". Where an item's
 *    operation offers a dry run, every item is checked that way first, so a
 *    stale plan runs nothing at all.
 * 4. The approval rules are asked again for each item, at the site's AI
 *    access level, lock and environment as they are now (the door's own
 *    rules, but for the page this request was approved on).
 * 5. The result of each item is kept on the request, and its inputs cleared.
 *
 * A plan of more operations than run inline goes to a data run instead,
 * recorded waiting for approval with the request: approving lets it go on
 * (`waiting_for_approval` → `queued`), and its steps run one item each
 * (`./approval-run-kind`).
 *
 * @module domains/agent-access/approvals/run-approved
 */
import type { JsonValue } from "../../../direct-api/types/jobs";
import { NextlyError } from "../../../errors/nextly-error";
import type { OperationRunActivity } from "../../../operations/run/activity";
import type { ApprovalDecider } from "../../../operations/run/approval";
import type {
  OperationRunOutcome,
  OperationRunRequest,
  RunCaller,
  SiteHandles,
} from "../../../operations/run/request";
import type { OperationList } from "../../../operations/list";
import type { OperationRunRecord } from "../../../operations/long/runs";

import type {
  ApprovalLongRuns,
  ApprovalRequests,
  ApprovalRunEnd,
} from "./approval-requests";
import {
  callerStanding,
  STANDINGS_THAT_RUN,
  type CallerStandingStore,
} from "./caller-standing";
import type {
  ApprovalItem,
  ApprovalItemResult,
  ApprovalRequestRow,
  CallerStanding,
} from "./types";

/**
 * Who an approved request runs as: the run path's caller, its handle to the
 * site's data, where its runs are recorded, and the rules each item is asked
 * about.
 *
 * @experimental
 */
export interface ApprovedRunCaller {
  readonly caller: RunCaller;
  readonly site: SiteHandles;
  readonly activity: OperationRunActivity;
  readonly approval: ApprovalDecider;
}

/**
 * What running an approved request takes.
 *
 * @experimental
 */
export interface ApprovedRunDeps {
  requests: ApprovalRequests;
  credentials: CallerStandingStore;
  /** The site's operation list, the door's. */
  operations: () => Promise<OperationList>;
  /** Who the request's caller runs as now. */
  callerFor: (request: ApprovalRequestRow) => Promise<ApprovedRunCaller>;
  /** The site's run record, for a long operation an item starts. */
  runs?: () => OperationRunRecord;
  /** Long plans' data runs. */
  longRuns?: () => ApprovalLongRuns;
  now?: () => number;
}

/** The codes a request that never ran because its caller fell ends with. */
const STANDING_CODES: Readonly<Record<CallerStanding, string>> = {
  standing: "",
  ended: "",
  revoked: "APPROVAL_CALLER_REVOKED",
  "signed-out": "APPROVAL_CALLER_SIGNED_OUT",
  deactivated: "APPROVAL_CALLER_DEACTIVATED",
  gone: "APPROVAL_CALLER_GONE",
};

/** The codes with which the run path says the target changed since the plan. */
const CHANGED_TARGET = new Set([
  "OPERATION_PLAN_CHANGED",
  "OPERATION_STOPPED_AT_CHANGED_TARGET",
]);

/** `value` as JSON, or null where it has no JSON form. */
function asJson(value: unknown): JsonValue {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JsonValue;
  } catch {
    return null;
  }
}

/** An error's code and the words safe to show. */
function errorOf(error: unknown): { code: string; message: string } {
  if (NextlyError.is(error)) {
    return { code: error.code, message: error.publicMessage };
  }
  return { code: "INTERNAL_ERROR", message: "The run failed." };
}

/**
 * The end of a request whose run failed before its next item started: the
 * items that ran before it keep their results, and the error's code says why.
 *
 * @experimental
 */
export function failedEnd(
  results: readonly ApprovalItemResult[],
  error: unknown
): ApprovalRunEnd {
  return {
    state: "failed",
    result: [...results],
    errorCode: errorOf(error).code,
  };
}

/**
 * How one item's run ended, as the request keeps it.
 *
 * @experimental
 */
export function itemResultOf(
  item: Pick<ApprovalItem, "operation">,
  outcome: OperationRunOutcome
): ApprovalItemResult {
  return {
    operation: item.operation,
    status: outcome.status,
    exitCode: outcome.exitCode,
    ...(outcome.status === "done" ? { result: asJson(outcome.result) } : {}),
    ...(outcome.job === undefined ? {} : { job: outcome.job.id }),
    ...(outcome.error === undefined ? {} : { error: errorOf(outcome.error) }),
  };
}

/**
 * Whether an item's run went on: it ran, or started its background run. Asked
 * of a run's outcome and of the result a request kept of one, which carries
 * the same status.
 */
export function wentOn(outcome: { readonly status: string }): boolean {
  return outcome.status === "done" || outcome.status === "started";
}

/**
 * How a request ends because its caller no longer stands, keeping `result`,
 * the items that ran before; null while the caller stands, or reached its
 * natural end. Asked before an inline run and before each item of a long one,
 * since a pass can be revoked between a long plan's steps.
 *
 * @experimental
 */
export async function standingEnd(
  deps: Pick<ApprovedRunDeps, "credentials" | "now">,
  request: Pick<ApprovalRequestRow, "credentialId">,
  result: readonly ApprovalItemResult[]
): Promise<ApprovalRunEnd | null> {
  const standing = await callerStanding(
    deps.credentials,
    request.credentialId,
    (deps.now ?? Date.now)()
  );
  if (STANDINGS_THAT_RUN.includes(standing)) return null;
  return { state: "failed", result, errorCode: STANDING_CODES[standing] };
}

/**
 * How the request ends after an item's run stopped it: out of date when
 * its target changed, failed otherwise.
 *
 * @experimental
 */
export function stoppedEnd(
  results: readonly ApprovalItemResult[]
): ApprovalRunEnd {
  const last = results.at(-1);
  const code = last?.error?.code ?? "APPROVAL_RUN_FAILED";
  return {
    state: CHANGED_TARGET.has(code) ? "out_of_date" : "failed",
    result: results,
    errorCode: code,
  };
}

/**
 * What the run path is asked for one item: its operation and the input its
 * caller sent, through the door it was asked at, bound to its plan.
 */
function requestFor(
  request: ApprovalRequestRow,
  item: ApprovalItem,
  caller: RunCaller,
  dryRun: boolean
): OperationRunRequest {
  return {
    operation: item.operation,
    input: item.input,
    door: request.door,
    caller,
    boundTo: { planId: item.planId, fingerprint: item.fingerprint },
    ...(dryRun ? { dryRun: true } : {}),
  };
}

/**
 * One request's items, run as its caller, from the runner's dependencies.
 *
 * @experimental
 */
export interface ItemRunner {
  /** Whether every item whose operation offers a dry run still matches its plan; else the end. */
  check(): Promise<ApprovalRunEnd | null>;
  run(item: ApprovalItem): Promise<OperationRunOutcome>;
}

/**
 * The item runner for `request`, as its caller is now.
 *
 * @experimental
 */
export async function itemRunnerFor(
  deps: Pick<ApprovedRunDeps, "operations" | "callerFor" | "runs">,
  request: ApprovalRequestRow
): Promise<ItemRunner> {
  const list = await deps.operations();
  const as = await deps.callerFor(request);
  const dependencies = {
    approval: as.approval,
    activity: as.activity,
    site: as.site,
    ...(deps.runs === undefined
      ? {}
      : { runs: { record: deps.runs(), operations: list.operations } }),
  };
  return {
    async check() {
      for (const item of request.items) {
        if (list.byId(item.operation)?.dryRun !== true) continue;
        const outcome = await list.run(
          requestFor(request, item, as.caller, true),
          dependencies
        );
        if (outcome.status !== "planned") {
          return stoppedEnd([itemResultOf(item, outcome)]);
        }
      }
      return null;
    },
    run: item =>
      list.run(requestFor(request, item, as.caller, false), dependencies),
  };
}

/** Let a long plan's data run go on, and answer the request as it stands. */
async function releaseLongRun(
  deps: ApprovedRunDeps,
  id: string,
  runId: string
): Promise<ApprovalRequestRow | null> {
  await deps.longRuns?.().release(runId);
  return deps.requests.get(id);
}

/** Run every item in order, stopping at the first that does not go on. */
async function runInline(
  deps: ApprovedRunDeps,
  request: ApprovalRequestRow
): Promise<ApprovalRunEnd> {
  const runner = await itemRunnerFor(deps, request);
  const stale = await runner.check();
  if (stale !== null) return stale;
  const results: ApprovalItemResult[] = [];
  for (const item of request.items) {
    const outcome = await runner.run(item);
    results.push(itemResultOf(item, outcome));
    if (!wentOn(outcome)) return stoppedEnd(results);
  }
  return { state: "ran", result: results, errorCode: null };
}

/**
 * Run the approved request `id`, once, as its caller, and answer how it
 * stands: ran, failed or out of date for a short plan; running for a long
 * one, whose data run goes on. A request not approved, or that another
 * runner took up, is answered as it stands, and nothing runs.
 *
 * @experimental
 */
export async function runApproved(
  deps: ApprovedRunDeps,
  id: string
): Promise<ApprovalRequestRow | null> {
  const request = await deps.requests.get(id);
  if (request === null) return null;
  // A long plan's request a runner claimed but whose data run a failure left
  // waiting: let it go again (a run already let go is left as it is).
  if (request.state === "running" && request.runId !== null) {
    return releaseLongRun(deps, request.id, request.runId);
  }
  if (request.state !== "approved") return request;
  // A long plan runs in its background run, even one a stop part-way left
  // without it: never inline.
  const held = await deps.requests.withLongRun(request);
  if (!(await deps.requests.claim(id))) return deps.requests.get(id);
  // After the claim, so a pass revoked up to the moment this runner took the
  // request still stops it; nothing has run yet. A check that could not be
  // made ends the request too: claimed, it would otherwise stay running, and
  // every later call would find it so and leave it.
  let fallen: ApprovalRunEnd | null;
  try {
    fallen = await standingEnd(deps, held, []);
  } catch (error) {
    fallen = failedEnd([], error);
  }
  if (fallen !== null) return deps.requests.finish(id, fallen);
  if (held.runId !== null) return releaseLongRun(deps, held.id, held.runId);
  let end: ApprovalRunEnd;
  try {
    end = await runInline(deps, request);
  } catch (error) {
    // A failure outside any item's run (the caller could not be read, the
    // list could not be built): nothing ran past it.
    end = failedEnd([], error);
  }
  return deps.requests.finish(id, end);
}
