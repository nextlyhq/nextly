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
import type {
  OperationApiKeysContext,
  OperationHandOver,
} from "../../../operations/definition";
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
import type { RunCredential } from "../../data/runs/run-credential";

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
  /** The credential the request was made with, which a background run an item starts is held to. */
  readonly startedWith?: RunCredential;
  /** The person's API keys, for an item that hands a key over; absent where none are made. */
  readonly apiKeys?: OperationApiKeysContext;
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
 * The code a request ends with when its run stopped part-way and nothing
 * will finish it: an operation that started and never said how it ended, or
 * operations never started.
 *
 * @experimental
 */
export const APPROVAL_RUN_INTERRUPTED = "APPROVAL_RUN_INTERRUPTED";

/**
 * An item marked started on its request, saved before the item runs, so a
 * run that stops during it is never taken for one that never started it.
 *
 * @experimental
 */
export function startedResult(
  item: Pick<ApprovalItem, "operation">
): ApprovalItemResult {
  return { operation: item.operation, status: "running", exitCode: 0 };
}

/**
 * How a short plan's request ends when its runner abandoned it
 * (`inlineRunAbandoned`), from the results it saved. Nothing runs again: an
 * item marked started reads as interrupted, as items never started do; one
 * that stopped the run ends it as that item's stop does; every item saved as
 * gone on means it ran.
 *
 * @experimental
 */
export function abandonedEnd(
  request: Pick<ApprovalRequestRow, "items" | "result">
): ApprovalRunEnd {
  const saved = request.result ?? [];
  const last = saved.at(-1);
  if (last?.status === "running") {
    return {
      state: "failed",
      result: saved.slice(0, -1),
      errorCode: APPROVAL_RUN_INTERRUPTED,
    };
  }
  if (last !== undefined && !wentOn(last)) return stoppedEnd(saved);
  if (saved.length >= request.items.length) {
    return { state: "ran", result: saved, errorCode: null };
  }
  return {
    state: "failed",
    result: saved,
    errorCode: APPROVAL_RUN_INTERRUPTED,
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
  dryRun: boolean,
  via: ApprovedRunVia
): OperationRunRequest {
  return {
    operation: item.operation,
    input: item.input,
    door: request.door,
    caller,
    boundTo: { planId: item.planId, fingerprint: item.fingerprint },
    // Names the run as this request's, and how it runs, so the run path
    // runs a page-only operation only while the page's decision is answered.
    approvedRun: { requestId: request.id, via },
    ...(dryRun ? { dryRun: true } : {}),
  };
}

/**
 * How an approved request's items run: while the person's decision on the
 * approval page is answered, or as the steps of a long plan's data run.
 *
 * @experimental
 */
export type ApprovedRunVia = NonNullable<
  OperationRunRequest["approvedRun"]
>["via"];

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
  request: ApprovalRequestRow,
  via: ApprovedRunVia
): Promise<ItemRunner> {
  const list = await deps.operations();
  const as = await deps.callerFor(request);
  const dependencies = {
    approval: as.approval,
    activity: as.activity,
    site: as.site,
    ...(as.startedWith === undefined ? {} : { startedWith: as.startedWith }),
    ...(as.apiKeys === undefined ? {} : { apiKeys: as.apiKeys }),
    ...(deps.runs === undefined
      ? {}
      : { runs: { record: deps.runs(), operations: list.operations } }),
  };
  return {
    async check() {
      for (const item of request.items) {
        if (list.byId(item.operation)?.dryRun !== true) continue;
        const outcome = await list.run(
          requestFor(request, item, as.caller, true, via),
          dependencies
        );
        if (outcome.status !== "planned") {
          return stoppedEnd([itemResultOf(item, outcome)]);
        }
      }
      return null;
    },
    run: item =>
      list.run(requestFor(request, item, as.caller, false, via), dependencies),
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

/**
 * Save `results` on the request as `row` read it: the request as it now
 * reads, or null where another writer moved it since (its run was taken as
 * abandoned and settled), which stops the run before anything more runs.
 */
async function savedProgress(
  deps: ApprovedRunDeps,
  row: ApprovalRequestRow,
  results: readonly ApprovalItemResult[]
): Promise<ApprovalRequestRow | null> {
  if (!(await deps.requests.saveResults(row, results))) return null;
  return deps.requests.get(row.id);
}

/** What running a claimed request's items shares from one item to the next. */
interface InlineRun {
  readonly deps: ApprovedRunDeps;
  /** Each item's result, in order, as the request keeps it. */
  readonly results: ApprovalItemResult[];
  readonly onHandOver: HandOverReceiver | undefined;
  /**
   * Set once an item that hands a secret over has run on, so any failure
   * after it ends the request as a lost hand-over.
   */
  handOverAtStake: boolean;
}

/** How one item's run left the request: the row as saved, to go on from, or its end. */
type ItemStep =
  | { readonly next: ApprovalRequestRow }
  | { readonly end: ApprovalRunEnd | null };

/**
 * Run `item` of the request as `row` reads it: marked started, run, its result
 * saved, and the secret it handed over given on only once that save went
 * through. Ends the request where the item does not go on, where the request
 * moved under the run (null), or where its key may have been made but was
 * neither confirmed nor revoked (a lost hand-over).
 */
async function runItem(
  run: InlineRun,
  runner: ItemRunner,
  row: ApprovalRequestRow,
  item: ApprovalItem
): Promise<ItemStep> {
  const { deps, results } = run;
  const started = await savedProgress(deps, row, [
    ...results,
    startedResult(item),
  ]);
  if (started === null) return { end: null };
  const outcome = await runner.run(item);
  results.push(itemResultOf(item, outcome));
  if (item.handsOver === true && wentOn(outcome)) run.handOverAtStake = true;
  if (item.handsOver === true && keyUnconfirmed(outcome)) {
    return { end: lostHandOverEnd(results) };
  }
  const saved = await savedProgress(deps, started, results);
  // A secret handed over whose result could not be saved is lost: the
  // request is settled as interrupted, and the page says the key may have
  // been made, so the secret never rides on an error.
  if (saved === null) return { end: null };
  if (outcome.handOver !== undefined) run.onHandOver?.(outcome.handOver);
  return wentOn(outcome) ? { next: saved } : { end: stoppedEnd(results) };
}

/**
 * Run every item of the claimed request in order, stopping at the first that
 * does not go on: its end, or null where the request moved under the run.
 * Each item is marked started before it runs and its result saved after, so
 * a run that stops part-way leaves what it did on the request, and the
 * request is settled from it rather than left running (`abandonedEnd`). A
 * failure outside any item's run ends it failed with the items that ran, or,
 * after an item that hands a secret over ran on, as a lost hand-over.
 */
async function runInline(
  deps: ApprovedRunDeps,
  claimed: ApprovalRequestRow,
  onHandOver: HandOverReceiver | undefined
): Promise<ApprovalRunEnd | null> {
  const results: ApprovalItemResult[] = [];
  const run: InlineRun = {
    deps,
    results,
    onHandOver,
    handOverAtStake: false,
  };
  try {
    const runner = await itemRunnerFor(deps, claimed, "page-decision");
    const stale = await runner.check();
    if (stale !== null) return stale;
    let row = claimed;
    for (const item of claimed.items) {
      const step = await runItem(run, runner, row, item);
      if ("end" in step) return step.end;
      row = step.next;
    }
    return { state: "ran", result: results, errorCode: null };
  } catch (error) {
    // After an item that hands a secret over ran on (its result's save
    // threw): the secret was never handed over, so the request ends as a lost
    // hand-over, whose page says the key may have been made.
    if (run.handOverAtStake) return lostHandOverEnd(results);
    // Outside any item's run (the caller could not be read, the list could
    // not be built, a save failed): nothing ran past it.
    return failedEnd(results, error);
  }
}

/**
 * Whether an item's run failed with a key that may have been made: written,
 * then neither read back nor revoked (`API_KEY_UNCONFIRMED`).
 */
function keyUnconfirmed(outcome: OperationRunOutcome): boolean {
  return (
    outcome.status === "failed" &&
    NextlyError.is(outcome.error) &&
    outcome.error.code === "API_KEY_UNCONFIRMED"
  );
}

/**
 * How a request ends whose hand-over was lost: a secret its run may have made
 * that the page will never show. Interrupted, as a run that stopped part-way
 * ends, which is how the page tells a lost hand-over (with the item that
 * hands over): it says the key may have been made, to check API keys and
 * revoke it. The secret is never on it.
 */
function lostHandOverEnd(
  results: readonly ApprovalItemResult[]
): ApprovalRunEnd {
  return {
    state: "failed",
    result: [...results],
    errorCode: APPROVAL_RUN_INTERRUPTED,
  };
}

/**
 * Where a secret an item's run handed over goes: the approval page's
 * decision, which answers it to the approving person once. Called only after
 * the item's result is saved on the request.
 *
 * @experimental
 */
export type HandOverReceiver = (secret: OperationHandOver) => void;

/**
 * Run the approved request `id`, once, as its caller, and answer how it
 * stands: ran, failed or out of date for a short plan; running for a long
 * one, whose data run goes on. A request not approved, or that another
 * runner took up, is answered as it stands, and nothing runs. A secret an
 * item hands over goes to `onHandOver` once its result is saved.
 *
 * @experimental
 */
export async function runApproved(
  deps: ApprovedRunDeps,
  id: string,
  onHandOver?: HandOverReceiver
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
  // As claimed, so the run's saves are fenced on the row it took up.
  const claimed = await deps.requests.get(id);
  const end =
    claimed?.state === "running"
      ? await runInline(deps, claimed, onHandOver)
      : null;
  return end === null ? deps.requests.get(id) : deps.requests.finish(id, end);
}
