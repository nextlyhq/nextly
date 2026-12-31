/**
 * The one path every operation runs through, whichever door asked:
 *
 * 1. parse the input against the operation's schema;
 * 2. refuse a door the operation does not declare (the chat door only for an
 *    operation chat apps may see);
 * 3. decide its access (`access.ts`): who asks paired with the door, then the
 *    person's permission, or one of the two kinds that run without access
 *    checks;
 * 4. plan the run (by reading only): what changes, what it sets off, its
 *    level, an ID and a fingerprint;
 * 5. for a run bound to a plan, compare the fresh plan's fingerprint with
 *    the plan's;
 * 6. hand the plan to the approval rules, a dry run's included, and go on
 *    only on an exact "run" (or, for a dry run, "hold"); a bound run whose
 *    plan changed is asked about as a dry run, and refused, with the fresh
 *    plan where the rules would show one;
 * 7. for a dry run, return the plan; otherwise run the operation's own code,
 *    through the service that owns the data. A long operation's code answers
 *    its background run's input instead, and the run is recorded on the
 *    site's run record (`operations/long/start`): its job comes back at once,
 *    as `started`.
 *
 * Every check before step 7 is a precondition: each runs before anything is
 * changed, and before any later step reads the site's data. A refusal ends
 * the run with exit 2 and names what to fix, and carries no plan, nor
 * anything the plan read, except a changed plan's refusal to a caller the
 * rules would show it to: a caller the rules refuse learns nothing of the
 * target. Input that does not parse, and a failure, the rules' own included,
 * end it with 1. A door renders the outcome its own way.
 *
 * This module is the only caller of an operation's `plan` and `run`: the
 * list's view leaves them out, and its `run` calls this.
 *
 * @module operations/run/run-operation
 * @experimental
 */
import {
  apiKeysNeedSignIn,
  approvalRequestsNeedSignIn,
  approvalsNotAvailable,
  operationDoorRefused,
  operationPageOnly,
  operationPlanChanged,
  operationStoppedAtChangedTarget,
} from "../../cli/errors/areas/operations";
import { CliError } from "../../cli/errors/cli-error";
import { approvalRequestView } from "../../domains/agent-access/approvals/request-view";
import { failureCode } from "../../domains/audit/failure-code";
import type { DataRunView } from "../../domains/data/runs/data-runs";
import type {
  RunCredential,
  RunStarter,
} from "../../domains/data/runs/run-credential";
import type { RunSteerer } from "../../domains/data/runs/run-kinds";
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import type {
  Door,
  OperationAccess,
  OperationAICaller,
  OperationApiKeysContext,
  OperationApprovalsContext,
  OperationContext,
  OperationDefinition,
  OperationHandOver,
  OperationPlan,
  OperationRunContext,
} from "../definition";
import type { ListedOperation } from "../list";
import { commandLists } from "../list-commands";
import { isOperationJob, type OperationJob } from "../long/job";
import {
  longOperationOf,
  type FollowedRuns,
  type OperationRunReads,
  type OperationRunsContext,
  type OperationRunsDependency,
} from "../long/runs";
import { startBackgroundRun } from "../long/start";

import { accessFor, type AccessRunReads } from "./access";
import type { OperationRunActivityOutcome, OperationRunRow } from "./activity";
import type {
  ApprovalAnswer,
  ApprovalQuestion,
  ApprovalRequestRef,
} from "./approval";
import { makePlan } from "./plan";
import { boundedSite } from "./site-boundary";
import {
  AI_SPEND_REFUSALS,
  RUN_EXIT_CODES,
  type OperationApprovalsDependency,
  type OperationRunDependencies,
  type OperationRunOutcome,
  type OperationRunPage,
  type OperationRunRequest,
  type OperationRunStatus,
  type RunCaller,
  type SiteHandles,
} from "./request";

/** An operation as the list holds it, with its own code, which only this path reads. */
export type RunnableOperation = ListedOperation &
  Pick<OperationDefinition, "plan" | "run">;

/** What of an operation its run's Activity log row is made from. */
type RecordedOperation = Pick<
  ListedOperation,
  "id" | "command" | "level" | "permission"
>;

/**
 * What of a plan its run's Activity log row is made from: its ID, its level, and the fingerprint
 * a bound run is compared by.
 *
 * @experimental
 */
export type RecordedPlan = Pick<OperationPlan, "id" | "level" | "fingerprint">;

/**
 * The outcome `status` ends with, its exit code read from the one table. A
 * refusal never carries a plan, whatever it was handed: what the plan read is
 * for someone the run may go ahead for.
 */
function ended(
  status: OperationRunStatus,
  rest: Omit<OperationRunOutcome, "status" | "exitCode" | "result"> & {
    result?: unknown;
  } = {}
): OperationRunOutcome {
  const { plan, ...others } = rest;
  return {
    status,
    exitCode: RUN_EXIT_CODES[status],
    result: null,
    ...others,
    ...(plan === undefined || status === "refused" ? {} : { plan }),
  };
}

/**
 * How a run ends that `error` stopped while it was planned or ran: refused
 * where AI's own spend check stopped it before anything was sent, else failed.
 */
function endedBy(
  error: unknown,
  rest: { plan?: OperationPlan } = {}
): OperationRunOutcome {
  const refusedToSpend =
    NextlyError.is(error) && AI_SPEND_REFUSALS.includes(String(error.code));
  return ended(refusedToSpend ? "refused" : "failed", { error, ...rest });
}

/** The issues a schema found, as one line each: `path: message`. */
function issueLines(
  issues: ReadonlyArray<{
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
  }>
): string[] {
  return issues.map(issue => {
    const path = (issue.path ?? [])
      .map(part => String(typeof part === "object" ? part.key : part))
      .join(".");
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  });
}

/**
 * The input parsed by `op`'s schema, or the refusal naming what is wrong with
 * it. A schema that throws rather than answers is a failure, not bad input.
 */
async function parsedInput(
  op: RunnableOperation,
  raw: unknown
): Promise<{ value: unknown } | { outcome: OperationRunOutcome }> {
  let result: Awaited<ReturnType<(typeof op.input)["~standard"]["validate"]>>;
  try {
    result = await op.input["~standard"].validate(raw);
  } catch (error) {
    return { outcome: ended("failed", { error }) };
  }
  if (result.issues === undefined) return { value: result.value };
  const lines = issueLines(result.issues);
  return {
    outcome: ended("invalid", {
      error: NextlyError.invalidInput({
        message: `The input for \`nextly ${op.command.join(" ")}\` is not valid. ${lines.join("; ")}.`,
        logContext: { operation: op.id, issues: lines },
      }),
    }),
  };
}

/** Bad input of the request's own shape: a dry run or a binding the operation can't take. */
function requestProblem(
  op: RunnableOperation,
  request: OperationRunRequest
): OperationRunOutcome | undefined {
  const words = `\`nextly ${op.command.join(" ")}\``;
  if (request.operation !== op.id) {
    return ended("invalid", {
      error: NextlyError.invalidInput({
        message: `The request names the operation "${request.operation}", not ${words} (${op.id}). Nothing was read or changed.`,
        logContext: { asked: request.operation, operation: op.id },
      }),
    });
  }
  if (request.dryRun === true && !op.dryRun) {
    return ended("invalid", {
      error: NextlyError.invalidInput({
        message: `${words} offers no dry run. Nothing was read or changed.`,
        logContext: { operation: op.id },
      }),
    });
  }
  if (request.boundTo !== undefined && op.plan === undefined) {
    return ended("invalid", {
      error: NextlyError.invalidInput({
        message: `${words} makes no plan, so a run of it can't be bound to one. Nothing was read or changed.`,
        logContext: { operation: op.id },
      }),
    });
  }
  return undefined;
}

/**
 * The plan for this run, or null for an operation that makes none (a plain
 * read); or the failure that stopped planning.
 */
async function planFor(
  op: RunnableOperation,
  context: OperationContext,
  input: unknown,
  made: PlansMade
): Promise<{ plan: OperationPlan | null } | { outcome: OperationRunOutcome }> {
  if (op.plan === undefined) return { plan: null };
  let phase: Phase<OperationContext> | undefined;
  try {
    // Inside the `try`: a door's handle that can't be read ends the plan as
    // a failure, never as a throw out of the run.
    phase = inPhase(context, "plan");
    const draft = await op.plan(phase.context, input);
    const plan = makePlan(op, input, draft);
    made.latest = plan;
    return { plan };
  } catch (error) {
    return { outcome: endedBy(error) };
  } finally {
    await phase?.close();
  }
}

/**
 * What the operation's own code is given, once its access is decided: the
 * door, the access, and the door's handle to the site's data for that access.
 * Project work reaches no site data, so no handle is asked for it.
 */
function contextFor(
  op: RunnableOperation,
  request: OperationRunRequest,
  ready: Checked,
  dependencies: OperationRunDependencies
): OperationContext | { outcome: OperationRunOutcome } {
  const { access } = ready;
  const runs = runsContextOf(ready.follows, dependencies.runs, request.caller);
  const approvals = approvalsContextOf(op, dependencies.approvals);
  // The person's keys only for an operation that hands a secret over: no
  // other operation's code is handed a way to make one.
  const apiKeys = op.handsOver === true ? dependencies.apiKeys : undefined;
  const handed = {
    ...(request.dryRun === true ? { dryRun: true } : {}),
    ...(runs === undefined ? {} : { runs }),
    ...(approvals === undefined ? {} : { approvals }),
    ...(apiKeys === undefined ? {} : { apiKeys }),
  };
  if (access.kind === "project") {
    // Project work reads the project's own files: the configuration file the caller named, where
    // it named one, is the one it loads.
    return {
      door: request.door,
      access,
      site: null,
      ...handed,
      ...(request.configPath === undefined
        ? {}
        : { configPath: request.configPath }),
    };
  }
  if (dependencies.site === undefined) {
    return { door: request.door, access, site: null, ...handed };
  }
  try {
    const aiCaller = aiCallerOf(op, access, request.caller, dependencies.site);
    return {
      door: request.door,
      access,
      site: dependencies.site.forAccess(access),
      ...handed,
      ...(aiCaller === undefined ? {} : { aiCaller }),
    };
  } catch (error) {
    return { outcome: ended("failed", { error }) };
  }
}

/**
 * Who the run acts as for AI's own functions, where the door hands it to an
 * operation of `op`'s plugin: the plugin that provides AI, and no other.
 */
function aiCallerOf(
  op: RunnableOperation,
  access: OperationAccess,
  caller: RunCaller,
  site: SiteHandles
): OperationAICaller | undefined {
  if (access.kind !== "person" || caller.kind !== "person") return undefined;
  const made = site.aiCallerFor?.(op.source, access.person);
  if (made === undefined) return undefined;
  return Object.freeze({
    ...made,
    ...(caller.apiKeyId === undefined ? {} : { apiKeyId: caller.apiKeyId }),
    holds: (permission: string) => caller.holds(permission),
  });
}

/**
 * The runs an operation judged on the run it reads or steers is given: the record (to read and
 * steer only), the long operation each run's kind names, the runs the access step found this
 * person may follow, and whether they may read what one made. None for any other operation, and
 * none on a door that keeps no runs.
 */
function runsContextOf(
  follows: FollowedRuns | undefined,
  runs: OperationRunsDependency | undefined,
  caller: RunCaller
): OperationRunsContext | undefined {
  if (follows === undefined || runs === undefined) return undefined;
  const { record, operations } = runs;
  return Object.freeze({
    record: {
      get: (id: string) => record.get(id),
      list: (input: Parameters<typeof record.list>[0]) => record.list(input),
      cancel: (id: string) => record.cancel(id),
      resume: (id: string, options?: { step?: number }) =>
        record.resume(id, options),
    },
    longOperation: (kind: string) => longOperationOf(operations, kind),
    // Only a person is ever let follow runs; anyone else reads none of what they made.
    mayRead: async (run: DataRunView) =>
      caller.kind === "person" &&
      record.mayRead(run, {
        id: caller.person.id,
        ...(caller.apiKeyId === undefined ? {} : { apiKeyId: caller.apiKeyId }),
        holds: permission => caller.holds(permission),
      }),
    follows,
  });
}

/** Each approvals context's reads for a plan, which settle nothing, kept beside it. */
const PLAN_READS = new WeakMap<
  OperationApprovalsContext,
  OperationApprovalsContext
>();

/**
 * The caller's own approval requests, as an operation that declares `own-approval-requests` is
 * given them: the one place they are held to the caller's sign-in family, which the door took
 * from the credential it resolved and never from the input. Each request is read as its caller
 * reads it everywhere (`approvalRequestView`). None for any other operation, and none where the
 * door knows no such sign-in, where such an operation is refused before it is planned.
 */
function approvalsContextOf(
  op: RunnableOperation,
  approvals: OperationApprovalsDependency | undefined
): OperationApprovalsContext | undefined {
  if (op.permission.kind !== "own-approval-requests") return undefined;
  if (approvals === undefined) return undefined;
  const { requests, familyId, origin } = approvals;
  const caller = { familyId };
  const view = (row: Parameters<typeof approvalRequestView>[0]) =>
    approvalRequestView(row, origin, Date.now());
  // A run reads each request settled, as the caller's route does: an expiry, an abandoned run
  // or a cancelled background run is recorded, so the state it answers is the request's own.
  const live: OperationApprovalsContext = Object.freeze({
    list: async (page: { readonly limit: number; readonly offset: number }) => {
      const { rows, total } = await requests.listForFamily(familyId, page);
      return { items: rows.map(view), total };
    },
    get: async (id: string) => view(await requests.getForFamily(id, caller)),
    withdraw: async (id: string) => view(await requests.withdraw(id, caller)),
  });
  // A plan writes nothing, so it reads each request as stored, its expiry derived from the clock
  // (`stateWordAt`), and may not withdraw one (`readOnlyForPlan`).
  PLAN_READS.set(
    live,
    Object.freeze({
      list: async (page: {
        readonly limit: number;
        readonly offset: number;
      }) => {
        const { rows, total } = await requests.listForFamily(familyId, page, {
          settle: false,
        });
        return { items: rows.map(view), total };
      },
      get: async (id: string) => view(await requests.peekForFamily(id, caller)),
      withdraw: refusedInPlan("plan-withdrew-an-approval-request"),
    })
  );
  return live;
}

/**
 * What the access step may read of the door's runs: one run's kind, and the door's operations.
 * Narrowed here so the step that decides who may go on can write nothing.
 */
function accessReadsOf(
  runs: OperationRunReads | undefined
): AccessRunReads | undefined {
  if (runs === undefined) return undefined;
  const { record } = runs;
  const steer = record.maySteer;
  return {
    kindOf: (id: string) => record.kindOf(id),
    operations: runs.operations,
    // Only where the record can ask it: a door's early check, before the
    // site's services start, knows no kind, and the run asks it again.
    ...(steer === undefined
      ? {}
      : {
          maySteer: (id: string, steerer: RunSteerer) =>
            steer.call(record, id, steerer),
        }),
  };
}

/** One phase's context, and how to end the phase (`BoundedHandle.close`). */
interface Phase<C extends OperationContext> {
  readonly context: C;
  readonly close: () => Promise<NextlyError | undefined>;
}

const NOTHING_HELD = (): Promise<undefined> => Promise.resolve(undefined);

/**
 * `context` as one phase of the run is given it: the site's data held to the
 * boundary of that phase (`site-boundary.ts`): read-only while planning, and
 * for the run, handing the plan's version to the write of its own entry.
 */
function inPhase<C extends OperationContext>(
  given: C,
  phase: "plan" | "run"
): Phase<C> {
  // A plan reads only: the runs and approval requests it is given can be read, never steered or
  // withdrawn.
  const context = phase === "plan" ? readOnlyForPlan(given) : given;
  if (context.site === null || context.access.kind === "project") {
    return { context, close: NOTHING_HELD };
  }
  const plan =
    "plan" in context ? (context.plan as OperationPlan | null) : null;
  const handle = boundedSite(context.site, {
    phase,
    access: context.access,
    ...(plan?.version === undefined ? {} : { version: plan.version }),
  });
  return { context: { ...context, site: handle.site }, close: handle.close };
}

/** A write a plan asked for, which a plan never makes. */
function refusedInPlan(reason: string): () => never {
  return () => {
    throw NextlyError.internal({ logContext: { reason } });
  };
}

/**
 * `context` with its runs and approval requests, where it has them, read-only: a cancel, a resume
 * or a withdrawal there is refused.
 */
function readOnlyForPlan<C extends OperationContext>(context: C): C {
  const { runs, approvals, apiKeys } = context;
  return {
    ...context,
    // A plan reads what a key would do; it never makes one.
    ...(apiKeys === undefined
      ? {}
      : {
          apiKeys: Object.freeze<OperationApiKeysContext>({
            grants: shape => apiKeys.grants(shape),
            agentMarkStored: () => apiKeys.agentMarkStored(),
            // Refused as a rejected promise, as the call it stands in for answers.
            make: () =>
              Promise.resolve().then(refusedInPlan("plan-made-an-api-key")),
          }),
        }),
    ...(runs === undefined
      ? {}
      : {
          runs: Object.freeze({
            ...runs,
            record: {
              get: runs.record.get,
              list: runs.record.list,
              cancel: refusedInPlan("plan-steered-a-run"),
              resume: refusedInPlan("plan-steered-a-run"),
            },
          }),
        }),
    ...(approvals === undefined
      ? {}
      : {
          approvals:
            PLAN_READS.get(approvals) ??
            Object.freeze({
              ...approvals,
              withdraw: refusedInPlan("plan-withdrew-an-approval-request"),
            }),
        }),
  };
}

/**
 * The plans made for one request, whatever its outcome shows. The run's
 * Activity log row names the latest even where the outcome withholds it, and
 * takes its level from the one the run went ahead on.
 */
interface PlansMade {
  /**
   * The latest made: the run's own, or the fresh one a changed target's refusal made; for a
   * plan's operation a door settled from its dry run, the plan that dry run was asked about.
   */
  latest: RecordedPlan | null;
  /**
   * The plan the run went ahead on, once it did. A fresh plan made after it
   * stopped can read lower (a draft the run published now plans as a read),
   * but what the run may have changed is judged by this one.
   */
  ran: OperationPlan | null;
}

/** The plan an outcome carries: none for an operation that makes none. */
function withPlan(plan: OperationPlan | null): { plan?: OperationPlan } {
  return plan === null ? {} : { plan };
}

/**
 * A request that passed every check before planning: its parsed input, its access and, for an
 * operation judged on the run it reads or steers, the runs the person may follow.
 */
interface Checked {
  readonly input: unknown;
  readonly access: OperationAccess;
  readonly follows?: FollowedRuns;
}

/**
 * The doors `op` runs on: those it declares, the chat door only when chat
 * apps may see it.
 */
function doorsOf(op: RunnableOperation): readonly Door[] {
  return op.doors.filter(door => door !== "chat" || op.chatExposed);
}

/**
 * The checks before anything is read: the request's shape, the input, the
 * door, then the access, in that order. Each is a precondition, so a refusal
 * here comes before the operation's own code is called at all.
 */
async function checked(
  op: RunnableOperation,
  request: OperationRunRequest,
  runs: OperationRunReads | undefined
): Promise<Checked | { outcome: OperationRunOutcome }> {
  const shapeProblem = requestProblem(op, request);
  if (shapeProblem !== undefined) return { outcome: shapeProblem };

  const parsed = await parsedInput(op, request.input);
  if ("outcome" in parsed) return parsed;

  const doors = doorsOf(op);
  if (!doors.includes(request.door)) {
    return {
      outcome: ended("refused", {
        error: operationDoorRefused(op.command, request.door, doors),
      }),
    };
  }

  const access = await accessFor(op, request.door, request.caller, {
    input: parsed.value,
    ...withReads(runs),
  });
  if (access.kind === "refused") {
    return { outcome: ended("refused", { error: access.error }) };
  }
  return {
    input: parsed.value,
    access: access.access,
    ...(access.follows === undefined ? {} : { follows: access.follows }),
  };
}

/** The run reads the access step is given, where the door keeps runs. */
function withReads(runs: OperationRunReads | undefined): {
  runs?: AccessRunReads;
} {
  const reads = accessReadsOf(runs);
  return reads === undefined ? {} : { runs: reads };
}

/**
 * Who asks, as the rules are told it. An unresolved asker is refused when
 * the access is decided, before the rules are asked; refused here too should
 * one reach them another way.
 */
function askerOf(caller: RunCaller): ApprovalQuestion["caller"] {
  if (caller.kind === "unresolved") {
    throw NextlyError.internal({
      logContext: { reason: "an unresolved asker reached the approval rules" },
    });
  }
  return caller.kind;
}

/**
 * What the approval rules are asked: the run's level from its plan (raised
 * by its input and target), or the declared one for a read with no plan.
 */
function approvalQuestion(
  op: RunnableOperation,
  request: OperationRunRequest,
  plan: OperationPlan | null,
  dryRun: boolean
): ApprovalQuestion {
  return {
    operation: {
      id: op.id,
      command: op.command,
      personOnly: op.personOnly === true,
      pageOnly: op.pageOnly === true,
      handsOver: op.handsOver === true,
    },
    door: request.door,
    caller: askerOf(request.caller),
    level: plan?.level ?? op.level,
    effects: op.effects,
    triggers: plan?.triggers ?? [],
    planId: plan?.id ?? null,
    plan:
      plan === null
        ? null
        : {
            items: plan.summary?.count ?? null,
            ...(plan.removesForGood === undefined
              ? {}
              : { removesForGood: plan.removesForGood }),
          },
    heldPlan:
      plan === null
        ? null
        : {
            id: plan.id,
            fingerprint: plan.fingerprint,
            steps: plan.steps,
            summary: plan.summary ?? null,
          },
    dryRun,
  };
}

/** Whether `value` is an approval request as the rules must hand one back. */
function isApprovalRequest(value: unknown): value is ApprovalRequestRef {
  if (typeof value !== "object" || value === null) return false;
  const request = value as Record<string, unknown>;
  return (
    typeof request.id === "string" &&
    typeof request.link === "string" &&
    typeof request.expiresAt === "string" &&
    request.state === "waiting" &&
    (request.summary === undefined || typeof request.summary === "string")
  );
}

/**
 * The rules' answer as the path obeys it. Only an exact "run", a "hold" with
 * its request, or a "refuse" with its error is read as given; anything else
 * (another spelling, no answer, a hold without a request) is a refusal, since
 * rules written in plain JavaScript can hand back anything.
 */
function obeyed(answer: unknown): ApprovalAnswer | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const given = answer as Record<string, unknown>;
  if (given.kind === "run") return { kind: "run" };
  if (given.kind === "hold" && isApprovalRequest(given.approval)) {
    return { kind: "hold", approval: given.approval };
  }
  if (given.kind === "refuse" && given.error instanceof CliError) {
    return { kind: "refuse", error: given.error };
  }
  return undefined;
}

/**
 * The refusal of a run whose target, or what it sets off, changed since its
 * plan: `error` says which (refused before anything changed, or stopped at a
 * write). The fresh plan goes back so the caller can ask again against what
 * is there now, but only once the rules, asked about it as a dry run of the
 * same request, would show it; where they refuse, their refusal goes back
 * with no plan. The one refusal that carries a plan: built here rather than
 * through `ended`, which keeps the plan off every other refusal. Both ways a
 * target is found changed come through here, so they can't disagree.
 */
async function changedPlanRefusal(
  op: RunnableOperation,
  request: OperationRunRequest,
  fresh: OperationPlan | null,
  error: CliError,
  dependencies: OperationRunDependencies
): Promise<OperationRunOutcome> {
  const answer = await rulesAnswer(op, request, fresh, true, dependencies);
  if ("outcome" in answer) {
    // A run stopped mid-way keeps its own refusal, which says what it kept;
    // the rules' refusal only withholds the plan. One that changed nothing
    // reports the rules' refusal, as a dry run of it would.
    // Whether the rules refused the fresh plan or failed on it.
    return error.code === "OPERATION_STOPPED_AT_CHANGED_TARGET"
      ? ended("refused", { error })
      : answer.outcome;
  }
  return {
    status: "refused",
    exitCode: RUN_EXIT_CODES.refused,
    result: null,
    ...withPlan(fresh),
    error,
  };
}

/**
 * The checks a run of `op` as `request` asks meets before anything is read: the request's shape,
 * the input, the door and the access, the same ones `runOperation` makes first. Answers the
 * outcome that ends the run there, or undefined where all pass. For a door that must know before
 * it starts the site's services, which may write as they start; the run still makes them again.
 * `runs` is what the access step may read of the door's runs, for an operation judged on the run
 * it reads or steers.
 */
export async function checkOperation(
  op: RunnableOperation,
  request: OperationRunRequest,
  runs?: OperationRunReads
): Promise<OperationRunOutcome | undefined> {
  const ready = await checked(op, request, runs);
  return "outcome" in ready ? ready.outcome : undefined;
}

/**
 * Runs `op` as `request` asks, through every step above, records the run in
 * the Activity log (`recordRun`), and answers how it ended. Never throws for
 * anything the operation's own code does: a failure comes back as the
 * outcome `failed`.
 */
export async function runOperation(
  op: RunnableOperation,
  request: OperationRunRequest,
  dependencies: OperationRunDependencies
): Promise<OperationRunOutcome> {
  const made: PlansMade = { latest: null, ran: null };
  const outcome = await outcomeOf(op, request, dependencies, made);
  await recordRun(op, request, outcome, made, dependencies);
  return outcome;
}

/**
 * What the operation's `run` is given: the context, the plan it was checked
 * against, and, for an approved request's run, the request's id, so a failure
 * of its run names the request in the log.
 */
function runContextOf(
  context: OperationContext,
  plan: OperationPlan | null,
  request: OperationRunRequest
): OperationRunContext {
  return {
    ...context,
    plan,
    ...(request.approvedRun === undefined
      ? {}
      : { approvedRequestId: request.approvedRun.requestId }),
  };
}

/** How a run of `op` as `request` asks ends, through every step above. */
async function outcomeOf(
  op: RunnableOperation,
  request: OperationRunRequest,
  dependencies: OperationRunDependencies,
  made: PlansMade
): Promise<OperationRunOutcome> {
  const ready = await checked(op, request, dependencies.runs);
  if ("outcome" in ready) return ready.outcome;

  const unprovided = withoutWhatItNeeds(op, request, dependencies);
  if (unprovided !== undefined) return unprovided;

  const context = contextFor(op, request, ready, dependencies);
  if ("outcome" in context) return context.outcome;

  const planned = await planFor(op, context, ready.input, made);
  if ("outcome" in planned) return planned.outcome;
  const { plan } = planned;

  // Compared before the rules are asked about the run: a run bound to a plan
  // whose target changed never asks to go ahead. A plan is made for every
  // bound run (`requestProblem` refuses binding an operation that makes
  // none), so the comparison always has one to read.
  if (
    request.boundTo !== undefined &&
    plan?.fingerprint !== request.boundTo.fingerprint
  ) {
    return changedPlanRefusal(
      op,
      request,
      plan,
      operationPlanChanged(op.command),
      dependencies
    );
  }

  const answer = await rulesAnswer(
    op,
    request,
    plan,
    request.dryRun === true,
    dependencies
  );
  if ("outcome" in answer) return answer.outcome;
  // A dry run goes no further: its plan is for the person who asked, or the
  // one who would approve it.
  if (request.dryRun === true) return ended("planned", withPlan(plan));
  if (answer.kind === "hold") {
    return ended("held", { approval: answer.approval, ...withPlan(plan) });
  }
  // A precondition, before the operation's own code is called: a page-only
  // operation runs only as an approved request's run from the approval
  // page's decision, whatever the rules answered, so no door's rules and no
  // data run can run one past the page.
  if (op.pageOnly === true && request.approvedRun?.via !== "page-decision") {
    return ended("refused", { error: operationPageOnly(op.command) });
  }
  made.ran = plan;
  return ranToEnd(
    op,
    request,
    runContextOf(context, plan, request),
    ready.input,
    dependencies,
    made
  );
}

/**
 * The rules' answer about this run, or the outcome that ends it there: their
 * refusal (any answer other than an exact "run" or "hold"), or their failure.
 * A dry run, and a bound run whose plan changed, are asked about as a dry run
 * of the same request, only to learn whether the plan may be shown.
 */
async function rulesAnswer(
  op: RunnableOperation,
  request: OperationRunRequest,
  plan: OperationPlan | null,
  stale: boolean,
  dependencies: OperationRunDependencies
): Promise<
  Exclude<ApprovalAnswer, { kind: "refuse" }> | { outcome: OperationRunOutcome }
> {
  let question: ApprovalQuestion;
  let given: unknown;
  let answer: ApprovalAnswer | undefined;
  try {
    // Inside the `try`, with the asking itself: a question that can't be put
    // (an asker the door could not settle) ends the run as a failure.
    question = approvalQuestion(
      op,
      request,
      plan,
      request.dryRun === true || stale
    );
    given = await dependencies.approval.decide(question);
    // Read inside the `try` too: an answer whose fields throw when read
    // ends as the rules failing, never as a throw out of the run.
    answer = obeyed(given);
  } catch (error) {
    return { outcome: ended("failed", { error }) };
  }
  if (answer !== undefined && answer.kind !== "refuse") return answer;
  // `ended` keeps the plan off every refusal: it is passed here only so that
  // one place, not each refusal, decides that.
  return {
    outcome: ended("refused", {
      ...withPlan(plan),
      error:
        answer?.error ??
        approvalsNotAvailable(op.command, question.level, request.door),
    }),
  };
}

/** How the operation's own code ended: what it answered, or what it threw. */
type Ran = { threw: false; result: unknown } | { threw: true; error: unknown };

/** Where a run's handed-over secret is kept until the run ends. */
interface HandOverSink {
  given: OperationHandOver | undefined;
}

/**
 * `context` with its hand-over for an operation that declares `handsOver`:
 * the secret kept in `sink`, once. A second hand-over is a failure of the
 * operation's code, never a second secret. Every other operation is given
 * none.
 */
function withHandOver(
  op: RunnableOperation,
  context: OperationRunContext,
  sink: HandOverSink
): OperationRunContext {
  if (op.handsOver !== true) return context;
  return {
    ...context,
    handOver: (secret: OperationHandOver) => {
      if (sink.given !== undefined) {
        throw NextlyError.internal({
          logContext: {
            reason: "operation-handed-over-twice",
            operation: op.id,
            // For the operator: the approved request whose run handed over twice.
            requestId: context.approvedRequestId ?? null,
          },
        });
      }
      sink.given = { key: secret.key };
    },
  };
}

/**
 * Runs the operation's own code, and answers how it ended, once every call
 * it started through the handle has settled. A refusal by the owning
 * service because the target changed since the plan, caught by the code or
 * not, ends as a changed plan's refusal: the rules let this run go ahead,
 * so a dry run of it would be shown its plan, and the fresh one goes back
 * where planning again succeeds.
 */
async function ranToEnd(
  op: RunnableOperation,
  request: OperationRunRequest,
  context: OperationRunContext,
  input: unknown,
  dependencies: OperationRunDependencies,
  made: PlansMade
): Promise<OperationRunOutcome> {
  let phase: Phase<OperationRunContext> | undefined;
  let ran: Ran;
  const sink: HandOverSink = { given: undefined };
  try {
    // Inside the `try`, as for the plan: a handle that can't be read ends
    // the run as a failure, with its plan.
    phase = inPhase(withHandOver(op, context, sink), "run");
    ran = { threw: false, result: await op.run(phase.context, input) };
  } catch (error) {
    ran = { threw: true, error };
  }
  const stale = await phase?.close();
  if (stale !== undefined) {
    return stoppedAtChangedTarget(
      op,
      request,
      context,
      input,
      dependencies,
      made
    );
  }
  if (ran.threw) {
    return endedBy(ran.error, withPlan(context.plan));
  }
  if (op.long) {
    return startedRun(op, request, context, ran.result, dependencies);
  }
  // The secret goes only on a done run's outcome, in its own field: a run
  // that stopped or failed carries none, so no error path holds it.
  return ended("done", {
    result: ran.result,
    ...withPlan(context.plan),
    ...outcomeExtras(op, ran.result),
    ...(sink.given === undefined ? {} : { handOver: sink.given }),
  });
}

/**
 * How a run ends whose door does not hand what its operation needs, or undefined where it does.
 * Said before a plan is made or approval asked, so an approved request never fails for it later.
 *
 * - A door that keeps no runs can neither start a long operation's run nor read or steer one: a
 *   failure of the site, never a refusal of the person.
 * - Nor can a door that doesn't say what the person asked with start one for them: the run would be
 *   held to nothing they, or the site, can take away.
 * - An operation on the caller's own approval requests never runs unscoped: where the door knows
 *   no command-line sign-in to hold them to (an API key, this machine), it is refused.
 * - An operation that hands a secret over is refused where the door hands it no person's keys
 *   to make one with (an API key's call, or any caller but a sign-in or its agent pass).
 */
function withoutWhatItNeeds(
  op: RunnableOperation,
  request: OperationRunRequest,
  dependencies: OperationRunDependencies
): OperationRunOutcome | undefined {
  if (dependencies.runs === undefined && needsRuns(op)) {
    return ended("failed", { error: noRunsKept(op, request.door) });
  }
  if (
    op.long &&
    request.caller.kind === "person" &&
    startedWithAt(request.door, dependencies) === undefined
  ) {
    return ended("failed", { error: noRunBound(op, request.door) });
  }
  if (
    op.permission.kind === "own-approval-requests" &&
    dependencies.approvals === undefined
  ) {
    return ended("refused", { error: approvalRequestsNeedSignIn(op.command) });
  }
  // A precondition, before anything is planned: an operation that hands a
  // secret over (a new API key) is handed the person's keys only for their own
  // command-line sign-in or one of its agent passes. A call with anything
  // else, an API key above all, is refused here, saying who may ask, rather
  // than failing inside the operation's plan.
  if (op.handsOver === true && dependencies.apiKeys === undefined) {
    return ended("refused", { error: apiKeysNeedSignIn(op.command) });
  }
  return undefined;
}

/** Whether `op` needs the door's run record: a long operation, or one judged on a run. */
function needsRuns(op: RunnableOperation): boolean {
  return op.long || op.permission.kind === "background-run";
}

/** The failure of a run that needs runs on a door that keeps none: the site's, not the person's. */
function noRunsKept(op: RunnableOperation, door: Door): NextlyError {
  return NextlyError.internal({
    logContext: {
      reason: "long-operation-door-keeps-no-runs",
      operation: op.id,
      door,
    },
  });
}

/** The failure of a long operation on a door that names no credential to hold its run to. */
function noRunBound(op: RunnableOperation, door: Door): NextlyError {
  return NextlyError.internal({
    logContext: {
      reason: "long-operation-door-names-no-credential",
      operation: op.id,
      door,
    },
  });
}

/**
 * What a person asking through `door` asks with: the credential the door resolved them from, or,
 * on their own machine, where none is presented, being its owner.
 */
function startedWithAt(
  door: Door,
  dependencies: OperationRunDependencies
): RunCredential | undefined {
  return (
    dependencies.startedWith ??
    (door === "local" ? { kind: "local-owner" } : undefined)
  );
}

/** Who a run through `door` is started by, and with what; null where no person asked for it. */
function starterAt(
  door: Door,
  access: OperationAccess,
  dependencies: OperationRunDependencies
): RunStarter | null {
  const startedBy = personIdOf(access);
  if (startedBy === null) return null;
  const credential = startedWithAt(door, dependencies);
  // Refused before anything was planned (`withoutWhatItNeeds`); refused here too should a run
  // reach this another way, rather than recorded as nobody's.
  if (credential === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "long-operation-door-names-no-credential", door },
    });
  }
  return { startedBy, credential };
}

/**
 * How a long operation's run ends once its code answered its background run's input: the run
 * recorded on the door's run record, its job handed back at once as `started`. A door that keeps
 * no runs can't start one, which is a failure of the run, never a refusal of the person.
 */
async function startedRun(
  op: RunnableOperation,
  request: OperationRunRequest,
  context: OperationRunContext,
  input: unknown,
  dependencies: OperationRunDependencies
): Promise<OperationRunOutcome> {
  const runs = dependencies.runs;
  if (runs === undefined) {
    return ended("failed", {
      error: noRunsKept(op, context.door),
      ...withPlan(context.plan),
    });
  }
  try {
    const job = await startBackgroundRun({
      record: runs.record,
      operation: op,
      input,
      starter: starterAt(context.door, context.access, dependencies),
      askedEarlier: request.approvedRun !== undefined,
      planDigest: context.plan?.fingerprint ?? null,
      door: context.door,
    });
    return ended("started", { job, ...withPlan(context.plan) });
  } catch (error) {
    return ended("failed", { error, ...withPlan(context.plan) });
  }
}

/** The account a run acts for, by ID, where a person asked for it. */
function personIdOf(access: OperationAccess): string | null {
  if (access.kind === "person") return access.person.id;
  if (access.kind === "maintenance" && typeof access.by === "object") {
    return access.by?.id ?? null;
  }
  return null;
}

/**
 * What a done run's outcome carries beside its result: the background run an operation judged on
 * the run it reads or steers answered (`job`), and where a list's page ended, from the `meta` of
 * its `{ items, meta }` result (`page`).
 */
function outcomeExtras(
  op: RunnableOperation,
  result: unknown
): { job?: OperationJob; page?: OperationRunPage } {
  const job =
    op.permission.kind === "background-run" && isOperationJob(result)
      ? { job: result }
      : {};
  const page = pageOf(op, result);
  return { ...job, ...(page === undefined ? {} : { page }) };
}

/** Whether `value` is a list's page, as its result's `meta` states one. */
function isRunPage(value: unknown): value is OperationRunPage {
  if (typeof value !== "object" || value === null) return false;
  const page = value as Record<string, unknown>;
  return (
    typeof page.limit === "number" &&
    (page.next === null || typeof page.next === "string") &&
    (page.total === null || typeof page.total === "number") &&
    typeof page.truncated === "boolean"
  );
}

/** Where a list operation's page ended: its result's `meta`, for a command that lists. */
function pageOf(
  op: RunnableOperation,
  result: unknown
): OperationRunPage | undefined {
  if (!commandLists(op.command)) return undefined;
  if (typeof result !== "object" || result === null) return undefined;
  const meta = (result as Record<string, unknown>).meta;
  if (!isRunPage(meta)) return undefined;
  return {
    limit: meta.limit,
    next: meta.next,
    total: meta.total,
    truncated: meta.truncated,
  };
}

/**
 * How a run the owning service stopped, because its target changed since
 * the plan, ends: its refusal, with the fresh plan where a dry run of the
 * same request would be shown one.
 */
async function stoppedAtChangedTarget(
  op: RunnableOperation,
  request: OperationRunRequest,
  context: OperationRunContext,
  input: unknown,
  dependencies: OperationRunDependencies,
  made: PlansMade
): Promise<OperationRunOutcome> {
  const stopped = operationStoppedAtChangedTarget(op.command);
  // The fresh plan goes back only where a dry run of the same request would
  // show one: the access is decided again first, as that dry run would
  // decide it, so a caller who has since lost the operation's permission
  // gets the stopped run's refusal, with no plan.
  const access = await accessFor(op, request.door, request.caller, {
    input,
    ...withReads(dependencies.runs),
  }).catch(() => undefined);
  if (access === undefined || access.kind === "refused") {
    return ended("refused", { error: stopped });
  }
  const fresh = await planFor(
    op,
    { door: context.door, access: access.access, site: context.site },
    input,
    made
  );
  // No fresh plan to show: the stopped run's own refusal, the rules asked
  // nothing about a plan that could not be made.
  if (!("plan" in fresh)) return ended("refused", { error: stopped });
  return changedPlanRefusal(op, request, fresh.plan, stopped, dependencies);
}

/** The refusals that say a run's target changed since its plan was made. */
const OUT_OF_DATE_CODES: ReadonlySet<string> = new Set([
  "OPERATION_PLAN_CHANGED",
  "OPERATION_STOPPED_AT_CHANGED_TARGET",
]);

/**
 * How `outcome` ends as an Activity log row says it, or undefined for a dry
 * run's plan, which gets no row. Input that does not parse is a refusal
 * there: the run was refused before anything was read. A bound run refused
 * because its fresh plan differs from the one it was bound to is out of
 * date, even where the rules then withheld that plan and refused it in
 * their own words.
 */
function activityOutcomeOf(
  outcome: OperationRunOutcome,
  request: OperationRunRequest,
  latest: RecordedPlan | null
): OperationRunActivityOutcome | undefined {
  switch (outcome.status) {
    case "planned":
      return undefined;
    case "started":
      // The operation ran as far as a run path takes it: its background run was recorded.
      return "done";
    case "done":
    case "held":
    case "failed":
      return outcome.status;
    case "invalid":
      return "refused";
    case "refused": {
      const code =
        outcome.error instanceof CliError ? outcome.error.code : undefined;
      if (code !== undefined && OUT_OF_DATE_CODES.has(code)) {
        return "out-of-date";
      }
      const boundTo = request.boundTo;
      return boundTo !== undefined &&
        latest !== null &&
        latest.fingerprint !== boundTo.fingerprint
        ? "out-of-date"
        : "refused";
    }
  }
}

/**
 * The Activity log row a run gets, or undefined for one that gets none:
 * - a dry run, whatever it answered: it changes nothing;
 * - a read, unless the door records reads (`recordsReads`): the level of
 *   the plan it went ahead on, raised by its input and target; for a run
 *   that never went ahead, its latest plan's; the declared one where no plan
 *   was made;
 * - project work, which reaches no site data, so the site's record is not
 *   where it is kept;
 * - a run no person asked for: a row names who acted, and only a person's
 *   run has someone to name. The work a deployment or no one runs is
 *   maintenance, which records its own system run.
 *
 * The plan is the latest one made: the fresh one for a run out of date, or
 * the run's own where making a fresh one failed; null for a run refused
 * before it was planned. Nothing of the input or of
 * what the plan read goes into the row.
 */
function rowOf(
  op: RecordedOperation,
  request: OperationRunRequest,
  outcome: OperationRunOutcome,
  made: PlansMade,
  recordsReads: boolean
): OperationRunRow | undefined {
  if (request.dryRun === true) return undefined;
  if (request.caller.kind !== "person") return undefined;
  if (op.permission.kind === "project") return undefined;
  const { latest } = made;
  const level = (made.ran ?? latest)?.level ?? op.level;
  if (level === "read" && !recordsReads) return undefined;
  const ended = activityOutcomeOf(outcome, request, latest);
  if (ended === undefined) return undefined;
  return {
    operation: { id: op.id, command: op.command },
    door: request.door,
    person: request.caller.person,
    plan: latest?.id ?? null,
    outcome: ended,
    level,
    reason:
      ended === "done" || ended === "held" ? null : failureCode(outcome.error),
    // A held run's row leads to the request it waits in.
    ...(ended === "held" && outcome.approval !== undefined
      ? { request: outcome.approval.id }
      : {}),
  };
}

/**
 * Writes the run's row, once the run has ended: after its writes settled,
 * and after the owning service rolled back a write that failed. A row that
 * can't be written leaves the outcome as it is, since the run already did
 * what it did, and is reported in the log instead.
 */
async function recordRun(
  op: RecordedOperation,
  request: OperationRunRequest,
  outcome: OperationRunOutcome,
  made: PlansMade,
  dependencies: Pick<OperationRunDependencies, "activity">
): Promise<void> {
  const row = rowOf(
    op,
    request,
    outcome,
    made,
    dependencies.activity.recordsReads === true
  );
  if (row === undefined) return;
  try {
    await dependencies.activity.record(row);
  } catch (error) {
    getNextlyLogger().warn({
      kind: "operation-run-activity-failed",
      operation: op.id,
      outcome: row.outcome,
      code: failureCode(error),
    });
  }
}

/**
 * How a door settled one operation of a plan from its dry run, outside this
 * path: held for approval with the plan's other operations, in the request
 * `held` names, on the plan the dry run made; or `stopped`, the dry run's own
 * refusal or failure, which ends the whole plan before anything changes, with
 * the plan the rules were asked about (`planned`) where it got that far. A
 * refusal never carries its plan, so the door hands it over apart, for the
 * row alone.
 *
 * @experimental
 */
export type SettledPlanItem =
  | { readonly held: ApprovalRequestRef; readonly plan: OperationPlan }
  | {
      readonly stopped: OperationRunOutcome;
      readonly planned?: RecordedPlan;
    };

/**
 * Writes the Activity log row of one operation of a plan sent to a door as one
 * call (`api/command-door/plan`), which the door settled from its dry run as
 * `settled` says, as a run of `op` as `request` asks. The row is the one this
 * path writes for a run that ends so (`rowOf`): held, naming the request and the
 * plan; or refused or failed, naming the error's code. Never throws: a row that
 * can't be written is reported in the log, as for every run.
 *
 * @experimental
 */
export async function recordPlanItem(
  op: RecordedOperation,
  request: OperationRunRequest,
  settled: SettledPlanItem,
  dependencies: Pick<OperationRunDependencies, "activity">
): Promise<void> {
  // The run the row describes is the real one, not the dry run that planned it.
  const asked: OperationRunRequest = { ...request, dryRun: false };
  if ("held" in settled) {
    const { held, plan } = settled;
    await recordRun(
      op,
      asked,
      ended("held", { approval: held, plan }),
      { latest: plan, ran: null },
      dependencies
    );
    return;
  }
  // Refused or failed: the row names the plan the rules were asked about and
  // takes its level, as a run refused here does; none where planning failed.
  await recordRun(
    op,
    asked,
    settled.stopped,
    { latest: settled.planned ?? null, ran: null },
    dependencies
  );
}
