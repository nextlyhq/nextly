/**
 * A plan through the command door: several operations sent in one call
 * (`{ plan: [{ operation, input }, ...], dryRun? }`), asked about as one, and
 * approved once on the approval page where any of them needs it, so an agent
 * asks a person once rather than once per operation.
 *
 * Before anything changes, in this order:
 *
 * 1. the plan holds 2 to 20 operations: one is sent in the single form, and
 *    twenty is as many as the approval page shows whole;
 * 2. each operation after the first counts as one more call against the
 *    caller's own limits, the first having been counted when the door admitted
 *    the call;
 * 3. every operation declares the `site` door, else the whole call gets the
 *    not-found answer an unknown ID gets, naming no place in the plan, so a
 *    caller learns nothing of operations it can't run;
 * 4. every operation is a change with a plan (a plan is what a person
 *    approves), none takes or hands over a secret (a request never keeps one
 *    beside other operations), none works on the caller's own approval
 *    requests (an approved request runs without the sign-in it finds them
 *    through), and none that runs only from the approval page's decision is in
 *    a plan long enough to run in the background once approved: else the call
 *    is refused as invalid input;
 * 5. each operation is planned in order as a dry run through the one run path,
 *    as the caller, and the door's own approval rules are asked about it
 *    (`siteApprovals`: an act kept for a person, the AI access level for that
 *    operation's own level, and the approval policy). The strictest answer
 *    wins: the first operation that is refused, or fails, ends the plan with
 *    its own error and nothing changes;
 * 6. two operations whose plans write the same entry or Single are refused:
 *    the second would find it changed by the first;
 * 7. a plan that needs no approval, and so would run now, is refused when it
 *    holds more than `INLINE_PLAN_ITEMS` operations: they would all run within
 *    the one call, longer than a caller waits for its answer.
 *
 * A plan that would run now is then counted whole against what one agent may
 * change on a live site (`./count-changes`), and refused where its items don't
 * fit; one of more than ever fit at once is refused however long it waits. One
 * that waits for a person is counted when it is held.
 *
 * An error about one operation (steps 4 to 6) carries its place in the plan,
 * counting from 0, only in the error's data (`planItems`), never in its
 * message, which stays what that operation alone would answer. A dry run
 * answers a refusal at step 5, 6 or 7, and a plan that never fits at once, as
 * what a run would do (below).
 *
 * Then, where any operation needs the approval page, the whole plan is held as
 * ONE approval request, every operation in the order sent, those that alone
 * would have run included, so it runs as one unit after one yes (202, as a
 * held single run is answered); one of more than `INLINE_PLAN_ITEMS` runs in
 * the background once approved. Otherwise every operation runs now, in order,
 * each bound to the plan step 5 made, and the plan stops at the first that
 * does not go on: the answer holds each operation's result, as an approved
 * request keeps them, and the exit code of the one that stopped it. Each
 * operation a held or dry-run answer names carries its plan and what it
 * declares that decides a person's question at their terminal (`declared`).
 * A dry run answers each operation's plan, the combined summary, and what a
 * run would do (`wouldBe`: run, held or refused, with the refusing
 * operation's error), and changes nothing.
 *
 * Every operation is planned against the site as it stands before the first
 * one runs, whether the plan runs now or once approved (`run-approved` checks
 * every plan again before its first operation runs). So an operation that
 * depends on an earlier one's change, such as a delete then a publish of the
 * same entries, finds its target changed and stops the plan there, the earlier
 * changes kept. Operations whose plans name the entry or Single they write
 * are refused up front when two name the same one (step 6); a plan that names
 * none, such as a delete's, can't be compared, so a plan's operations must be
 * independent of each other.
 *
 * The Activity log: a held plan writes one row for each operation, held,
 * naming the request; a plan refused at an operation writes that operation's
 * refused row; a plan that runs writes each operation's own row as it runs; a
 * dry run writes none.
 *
 * @module api/command-door/plan
 * @experimental
 */
import type { CliError } from "../../cli/errors/cli-error";
import {
  approvalRequestRef,
  INLINE_PLAN_ITEMS,
  type HoldRequest,
} from "../../domains/agent-access/approvals/approval-requests";
import {
  itemResultOf,
  wentOn,
} from "../../domains/agent-access/approvals/run-approved";
import { summaryOf } from "../../domains/agent-access/approvals/summary";
import type {
  ApprovalItem,
  ApprovalItemResult,
} from "../../domains/agent-access/approvals/types";
import type { CountedRun } from "../../domains/agent-access/limits/agent-changes";
import {
  approvalGroupOf,
  cannotBeUndone,
} from "../../domains/agent-access/policy/approval-list";
import type { PolicyEnvironment } from "../../domains/agent-access/policy/policy";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationPlan } from "../../operations/definition";
import type { ListedOperation, OperationList } from "../../operations/list";
import {
  RUN_EXIT_CODES,
  type OperationRunDependencies,
  type OperationRunOutcome,
  type OperationRunRequest,
} from "../../operations/run/request";
import {
  recordPlanItem,
  type RecordedPlan,
} from "../../operations/run/run-operation";
import { mayWrite } from "../../operations/start-up-checks";
import { respondAccepted, respondAction } from "../response-shapes";

import {
  changesTakenFor,
  neverAtOnce,
  oneRowPerLimit,
  tellingOfRuns,
  type TakeChanges,
} from "./count-changes";
import { PLAN_OPERATIONS } from "./discovery/document";
import {
  approvalItemOf,
  holdCounted,
  DOOR,
  environmentOf,
  failureOf,
  heldCallerOf,
  noSuchOperation,
  refusalOf,
  runDependenciesOf,
  siteApprovals,
  type CommandDoorActor,
  type CommandDoorCallContext,
  type CommandDoorPlanCall,
  type SpendCalls,
} from "./run";

/**
 * What a plan's call runs with: what a single call does, and how to count the
 * plan's further operations against the caller's limits.
 *
 * @experimental
 */
export interface CommandDoorPlanContext extends CommandDoorCallContext {
  readonly spend: SpendCalls;
}

/** One operation of a plan, as the call sent it, with its place and its operation. */
interface PlanItem {
  readonly index: number;
  readonly op: ListedOperation;
  readonly input: unknown;
}

/** An operation of a plan once planned: its plan, and whether it alone needs the page. */
interface PlannedItem extends PlanItem {
  readonly plan: OperationPlan;
  readonly page: boolean;
}

/** What planning every operation came to: each planned, or the first that ended it. */
interface Planning {
  readonly planned: readonly PlannedItem[];
  readonly stopped?: {
    readonly item: PlanItem;
    readonly outcome: OperationRunOutcome;
    /** The plan the rules were asked about, where planning got that far. */
    readonly plan?: RecordedPlan;
  };
}

/** What a dry run of a plan says a run would do. */
type WouldBe = "run" | "held" | "refused";

/**
 * `error` about the operations at `indexes` of a plan: the same code, words,
 * status and data, with the places added to its data (`planItems`), never to
 * its words.
 */
function atItems(error: NextlyError, indexes: readonly number[]): NextlyError {
  const planItems = [...indexes];
  return new NextlyError({
    code: error.code,
    publicMessage: error.publicMessage,
    statusCode: error.statusCode,
    publicData: Object.assign({}, error.publicData, { planItems }),
    ...(error.messageKey === undefined ? {} : { messageKey: error.messageKey }),
    ...(error.logMessage === undefined ? {} : { logMessage: error.logMessage }),
    logContext: { ...error.logContext, planItems },
    cause: error,
  });
}

/** The refusal of a plan of `count` operations, or null where it holds 2 to 20. */
function sizeRefusal(count: number): NextlyError | null {
  if (count < PLAN_OPERATIONS.least) {
    return NextlyError.invalidInput({
      message: `A plan holds ${PLAN_OPERATIONS.least} to ${PLAN_OPERATIONS.most} operations, and this one holds ${count}. Send one operation in the single form: { "operation": "<id>", "input": { ... } }.`,
      logContext: { reason: "command-door-plan-too-small", count },
    });
  }
  if (count > PLAN_OPERATIONS.most) {
    return NextlyError.invalidInput({
      message: `A plan holds at most ${PLAN_OPERATIONS.most} operations, and this one holds ${count}. Split it into plans of ${PLAN_OPERATIONS.most} or fewer.`,
      logContext: { reason: "command-door-plan-too-large", count },
    });
  }
  return null;
}

/**
 * The plan's operations, each found on the list (step 3): one this door does
 * not run makes the whole call the not-found an unknown ID gets, with no place
 * in the plan, before anything else is said about any operation.
 */
function itemsOf(call: CommandDoorPlanCall, list: OperationList): PlanItem[] {
  return call.plan.map((sent, index) => {
    const op = list.byId(sent.operation);
    if (op === undefined || !op.doors.includes(DOOR)) {
      throw noSuchOperation(sent.operation);
    }
    return { index, op, input: sent.input };
  });
}

/**
 * The refusal of an operation that has no place in a plan of `count` (step 4),
 * or null: one that changes nothing or makes no plan, since a plan is what a
 * person approves; one that takes or hands over a secret, which an approval
 * request never keeps beside other operations; one on the caller's own
 * approval requests, which it reads through the sign-in this call came with,
 * where an approved request's run, as its caller with no such sign-in, would
 * be refused before its first operation, after a person said yes; and one that
 * runs only from the approval page's own decision in a plan long enough to run
 * as a background data run once approved, where it never could.
 */
function notPlannable(item: PlanItem, count: number): NextlyError | null {
  const { op } = item;
  const words = `\`nextly ${op.command.join(" ")}\``;
  if (!mayWrite(op) || !op.dryRun) {
    return atItems(
      NextlyError.invalidInput({
        message: `${words} changes nothing, or makes no plan, so it has no place in a plan, which is what a person approves. Send it on its own.`,
        logContext: { reason: "command-door-plan-unplannable", op: op.id },
      }),
      [item.index]
    );
  }
  if (op.handsOver === true || (op.secretInputs ?? []).length > 0) {
    return atItems(
      NextlyError.invalidInput({
        message: `${words} takes or hands over a secret, which an approval request never keeps beside other operations. Send it on its own.`,
        logContext: { reason: "command-door-plan-secret", op: op.id },
      }),
      [item.index]
    );
  }
  if (op.permission.kind === "own-approval-requests") {
    return atItems(
      NextlyError.invalidInput({
        message: `${words} works on your own approval requests, which a plan held for approval can't reach once it is approved. Send it on its own.`,
        logContext: { reason: "command-door-plan-own-requests", op: op.id },
      }),
      [item.index]
    );
  }
  if (op.pageOnly === true && count > INLINE_PLAN_ITEMS) {
    return atItems(
      NextlyError.invalidInput({
        message: `${words} runs only while its approval is answered on the approval page, which a plan of more than ${INLINE_PLAN_ITEMS} operations is not: it runs in the background once approved. Send it in a plan of ${INLINE_PLAN_ITEMS} or fewer.`,
        logContext: { reason: "command-door-plan-page-only", op: op.id },
      }),
      [item.index]
    );
  }
  return null;
}

/** The run path's request for `item`, as the caller, through this door. */
function requestOf(
  item: PlanItem,
  actor: CommandDoorActor
): OperationRunRequest {
  return {
    operation: item.op.id,
    input: item.input,
    door: DOOR,
    caller: actor.caller,
  };
}

/**
 * Each operation planned in order as a dry run, as the caller, with the door's
 * own approval rules asked about it (step 5), until the first that is refused
 * or fails. Whether one alone would wait for the approval page is noted, and
 * its plan shown, only where the plan could be held as a request (a CLI
 * credential's call, on a site that keeps requests); elsewhere it is refused,
 * as its run alone would be.
 */
async function planEach(
  items: readonly PlanItem[],
  context: CommandDoorPlanContext,
  actor: CommandDoorActor,
  environment: PolicyEnvironment,
  list: OperationList
): Promise<Planning> {
  const { caller, access, origin, deps } = context;
  const holdable = caller.kind === "cli" && deps.approvals !== undefined;
  const dependencies = runDependenciesOf(actor, list, caller, origin, deps);
  const planned: PlannedItem[] = [];
  for (const item of items) {
    const asked: { page: boolean; plan?: RecordedPlan } = { page: false };
    const rules = siteApprovals(actor.credential, access, environment, () => {
      asked.page = true;
      return Promise.resolve(holdable ? { kind: "run" } : null);
    });
    const outcome = await list.run(
      { ...requestOf(item, actor), dryRun: true },
      {
        approval: {
          decide: question => {
            // The plan the rules are asked about, kept for the Activity row
            // of a refusal, which the outcome never carries.
            if (question.heldPlan !== null) {
              asked.plan = {
                id: question.heldPlan.id,
                fingerprint: question.heldPlan.fingerprint,
                level: question.level,
              };
            }
            return rules.decide(question);
          },
        },
        ...dependencies,
      }
    );
    if (outcome.status !== "planned") {
      return {
        planned,
        stopped: {
          item,
          outcome,
          ...(asked.plan === undefined ? {} : { plan: asked.plan }),
        },
      };
    }
    if (outcome.plan === undefined) {
      // Every operation here offers a dry run (step 4), so the run path makes
      // a plan for each: none is a fault of the run path, never of the caller.
      throw NextlyError.internal({
        logContext: {
          reason: "plan-item-planned-without-a-plan",
          op: item.op.id,
        },
      });
    }
    planned.push({ ...item, plan: outcome.plan, page: asked.page });
  }
  return { planned };
}

/**
 * The refusal of two operations whose plans write the same entry or Single
 * (step 6), naming both places, or null. Only a plan that names what it writes
 * (`version`) can be compared; a delete names none.
 */
function sameEntryRefusal(planned: readonly PlannedItem[]): NextlyError | null {
  const seen = new Map<string, number>();
  for (const item of planned) {
    const written = item.plan.version;
    if (written === undefined) continue;
    const key =
      "single" in written
        ? JSON.stringify(["single", written.single])
        : JSON.stringify(["entry", written.collection, written.id]);
    const first = seen.get(key);
    if (first !== undefined) {
      return atItems(
        NextlyError.invalidInput({
          message:
            "Two operations of the plan change the same entry, so the second would find it changed by the first and stop there. Send them in two plans, one after the other.",
          logContext: { reason: "command-door-plan-same-entry" },
        }),
        [first, item.index]
      );
    }
    seen.set(key, item.index);
  }
  return null;
}

/**
 * The refusal of a plan of `count` operations that would run now, needing no
 * approval, past `INLINE_PLAN_ITEMS` (step 7), or null. Every operation of a
 * plan that runs now runs within this one call, so a longer one could outlast
 * the time a caller waits for its answer and leave it not knowing which ran.
 * A plan held for approval has no such bound: past the same number, it runs in
 * the background once approved.
 */
function runsNowRefusal(count: number): NextlyError | null {
  if (count <= INLINE_PLAN_ITEMS) return null;
  return NextlyError.invalidInput({
    message: `A plan that needs no approval runs now, within this one call, so it holds at most ${INLINE_PLAN_ITEMS} operations, and this one holds ${count}. Split it into plans of ${INLINE_PLAN_ITEMS} or fewer.`,
    logContext: { reason: "command-door-plan-runs-now-too-long", count },
  });
}

/**
 * `item` as an approval request keeps it, placed on the approval page as the
 * policy places a run of its operation, whether or not it alone needs the page.
 */
function approvalItemFor(item: PlannedItem): ApprovalItem {
  const { op, plan } = item;
  return approvalItemOf(
    { id: op.id, command: op.command, handsOver: op.handsOver === true },
    item.input,
    {
      id: plan.id,
      fingerprint: plan.fingerprint,
      steps: plan.steps,
      summary: plan.summary ?? null,
    },
    plan.level,
    {
      group: approvalGroupOf(op.id, op.effects),
      cannotBeUndone: cannotBeUndone(op.effects),
    }
  );
}

/**
 * What `op` declares that decides the question a person's own run of it asks at their terminal
 * before it is sent (`questionFor` in `cli/site-questions`), beside its plan's `effects`: whether
 * it works on content, and its permission's kind, with the stored permission's name for that
 * kind alone. The command line holds no declaration of an operation only the site lists, such as
 * a plugin's or a collection's, so the site states it.
 */
function declaredOf(op: ListedOperation) {
  const { permission } = op;
  return {
    ...(op.content === undefined ? {} : { content: op.content }),
    permission:
      permission.kind === "permission"
        ? { kind: permission.kind, name: permission.name }
        : { kind: permission.kind },
  };
}

/** Each planned operation as an answer names it: its ID, what it declares, and its plan. */
function answeredItems(planned: readonly PlannedItem[]) {
  return planned.map(item => ({
    operation: item.op.id,
    declared: declaredOf(item.op),
    plan: item.plan,
  }));
}

/** The error an answer carries, in the door's error shape, its data included. */
function errorShapeOf(error: NextlyError) {
  return {
    code: String(error.code),
    message: error.publicMessage,
    ...(error.publicData === undefined ? {} : { data: error.publicData }),
  };
}

/**
 * A dry run's answer: each operation's plan, the combined summary ("Publish 3
 * posts, delete 1 post"), and what a run would do, with the refusing
 * operation's error where it would be refused. Changes nothing.
 */
function dryRunAnswer(
  planned: readonly PlannedItem[],
  wouldBe: WouldBe,
  refusal?: NextlyError
): Response {
  const words: Record<WouldBe, string> = {
    run: "It would run now.",
    held: "It would wait for one approval.",
    refused: "It would be refused.",
  };
  return respondAction(
    `Planned the plan. ${words[wouldBe]} Nothing was changed.`,
    {
      status: "planned",
      exitCode:
        wouldBe === "refused" ? RUN_EXIT_CODES.refused : RUN_EXIT_CODES.planned,
      wouldBe,
      summary:
        wouldBe === "refused" ? null : summaryOf(planned.map(approvalItemFor)),
      items: answeredItems(planned),
      ...(refusal === undefined ? {} : { error: errorShapeOf(refusal) }),
    }
  );
}

/**
 * How a plan ends at the operation that ended its planning: a dry run that was
 * refused or given input that does not parse answers that it would be refused;
 * anything else throws the operation's error, with its place, and a run's
 * refusal is recorded as that operation's own refused run.
 */
async function stoppedAnswer(
  planning: Planning & { stopped: NonNullable<Planning["stopped"]> },
  dryRun: boolean,
  actor: CommandDoorActor
): Promise<Response> {
  const { item, outcome, plan } = planning.stopped;
  const error = atItems(
    outcome.status === "refused"
      ? refusalOf(outcome.error)
      : failureOf(outcome.error),
    [item.index]
  );
  if (dryRun && outcome.status !== "failed") {
    return dryRunAnswer(planning.planned, "refused", error);
  }
  if (!dryRun) {
    await recordPlanItem(
      item.op,
      requestOf(item, actor),
      { stopped: outcome, ...(plan === undefined ? {} : { planned: plan }) },
      actor
    );
  }
  throw error;
}

/** A planned operation, as the limit on agents' changes counts it. */
function runOf({ op, plan }: PlannedItem): CountedRun {
  return {
    operation: op,
    level: plan.level,
    items: plan.summary?.count ?? null,
  };
}

/**
 * Refuses the whole plan with `error`, for changing more than its agent may:
 * thrown, once the refusal is recorded, as one row on the plan's first
 * operation. The limit is the plan's own, so the error names no place in it.
 */
async function refusedByLimit(
  error: CliError,
  planned: readonly PlannedItem[],
  { caller, changes }: Pick<CommandDoorPlanContext, "caller" | "changes">,
  actor: CommandDoorActor
): Promise<never> {
  const [first] = planned;
  if (first !== undefined) {
    await recordPlanItem(
      first.op,
      requestOf(first, actor),
      {
        stopped: {
          status: "refused",
          exitCode: RUN_EXIT_CODES.refused,
          result: null,
          error,
        },
        planned: first.plan,
      },
      { activity: oneRowPerLimit(actor.activity, { caller, changes }) }
    );
  }
  throw refusalOf(error);
}

/**
 * Holds the whole plan as one approval request, every operation in the order
 * sent, and records each as held, naming the request. Asking again for the same
 * plan finds the request that waits (`ApprovalRequests.hold`), in the same
 * order only: the order is part of what is approved.
 */
async function heldAnswer(
  planned: readonly PlannedItem[],
  context: CommandDoorPlanContext,
  actor: CommandDoorActor,
  environment: PolicyEnvironment,
  take: TakeChanges
): Promise<Response> {
  const { caller, deps, origin } = context;
  if (caller.kind !== "cli" || deps.approvals === undefined) {
    // Planning refuses an operation that needs the page wherever no request
    // can be held (`planEach`), so none reaches here: a fault of this module.
    throw NextlyError.internal({
      logContext: { reason: "plan-held-without-requests" },
    });
  }
  const asked: HoldRequest = {
    caller: heldCallerOf(caller.credential),
    door: DOOR,
    environment,
    items: planned.map(approvalItemFor),
  };
  const held = await holdCounted(
    deps.approvals(),
    asked,
    take,
    planned.map(runOf)
  );
  if ("uncounted" in held)
    return refusedByLimit(held.uncounted, planned, context, actor);
  const approval = approvalRequestRef(held.request, origin);
  for (const item of planned) {
    await recordPlanItem(
      item.op,
      requestOf(item, actor),
      { held: approval, plan: item.plan },
      actor
    );
  }
  return respondAccepted(
    `The plan of ${planned.length} operations waits for a person's approval.`,
    {
      status: "held",
      exitCode: RUN_EXIT_CODES.held,
      approval,
      items: answeredItems(planned),
    }
  );
}

/**
 * Runs every operation in order through the one run path, each bound to the
 * plan it was planned on, and stops at the first that does not go on. The
 * door's rules are asked again for each; one that would now wait for the page
 * is refused naming it, since a plan runs whole or waits whole. Answers each
 * operation's result, as an approved request keeps them, with the exit code of
 * the one that stopped it.
 */
async function ranAnswer(
  planned: readonly PlannedItem[],
  context: CommandDoorPlanContext,
  actor: CommandDoorActor,
  environment: PolicyEnvironment,
  list: OperationList,
  take: TakeChanges
): Promise<Response> {
  const { caller, access, origin, deps } = context;
  // The whole plan at once, before its first operation runs: one that would
  // run into the limit half way changes nothing instead.
  const taken = await take(planned.map(runOf), "now");
  if (taken.error !== null)
    return refusedByLimit(taken.error, planned, context, actor);
  let began = false;
  const dependencies = {
    approval: tellingOfRuns(
      siteApprovals(actor.credential, access, environment, null),
      () => {
        began = true;
      }
    ),
    ...runDependenciesOf(actor, list, caller, origin, deps),
  };
  try {
    return await ranInOrder(planned, actor, list, dependencies);
  } finally {
    // The plan keeps its whole count once one operation was let go ahead.
    if (!began) await taken.giveBack?.();
  }
}

/** Runs `planned` in order, up to the first that does not go on, and answers how it ended. */
async function ranInOrder(
  planned: readonly PlannedItem[],
  actor: CommandDoorActor,
  list: OperationList,
  dependencies: OperationRunDependencies
): Promise<Response> {
  const results: ApprovalItemResult[] = [];
  for (const item of planned) {
    const outcome = await list.run(
      {
        ...requestOf(item, actor),
        boundTo: { planId: item.plan.id, fingerprint: item.plan.fingerprint },
      },
      dependencies
    );
    results.push(itemResultOf({ operation: item.op.id }, outcome));
    if (!wentOn(outcome)) {
      return respondAction(
        `Stopped after ${results.length - 1} of ${planned.length} operations ran.`,
        { status: "stopped", exitCode: outcome.exitCode, results }
      );
    }
  }
  return respondAction(`Ran ${planned.length} operations.`, {
    status: "done",
    exitCode: RUN_EXIT_CODES.done,
    results,
  });
}

/**
 * Run the plan `call` sends, as the context's caller, by the steps above, and
 * answer how it ended.
 *
 * @experimental
 */
export async function runPlanAtCommandDoor(
  call: CommandDoorPlanCall,
  context: CommandDoorPlanContext
): Promise<Response> {
  const dryRun = call.dryRun === true;
  const size = sizeRefusal(call.plan.length);
  if (size !== null) throw size;
  // A precondition, before any operation is read or planned.
  await context.spend(call.plan.length - 1);
  const list = await context.deps.operations();
  const items = itemsOf(call, list);
  for (const item of items) {
    const refused = notPlannable(item, items.length);
    if (refused !== null) throw refused;
  }
  const actor = await context.deps.actorFor(context.caller);
  const environment = await environmentOf(context.deps);
  const planning = await planEach(items, context, actor, environment, list);
  if (planning.stopped !== undefined) {
    return stoppedAnswer(
      { ...planning, stopped: planning.stopped },
      dryRun,
      actor
    );
  }
  const held = planning.planned.some(item => item.page);
  // Steps 6 and 7, once every operation is planned: a dry run answers that a
  // run would be refused, as it answers a refusal at step 5.
  const refused =
    sameEntryRefusal(planning.planned) ??
    (held ? null : runsNowRefusal(planning.planned.length));
  if (refused !== null) {
    if (dryRun) return dryRunAnswer(planning.planned, "refused", refused);
    throw refused;
  }
  const counted = {
    caller: context.caller,
    credential: actor.credential,
    environment,
    changes: context.changes,
  };
  if (dryRun) {
    const never = held
      ? null
      : neverAtOnce(counted, planning.planned.map(runOf));
    return never === null
      ? dryRunAnswer(planning.planned, held ? "held" : "run")
      : dryRunAnswer(planning.planned, "refused", never);
  }
  const take = changesTakenFor(counted);
  return held
    ? heldAnswer(planning.planned, context, actor, environment, take)
    : ranAnswer(planning.planned, context, actor, environment, list, take);
}
