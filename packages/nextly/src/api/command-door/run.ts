/**
 * Running an operation through the command door, once the door has admitted
 * its caller.
 *
 * The call's body names the operation, its input and whether only its plan
 * is asked for (`{ operation, input, dryRun? }`), parsed here at the
 * boundary; or a plan of several operations, approved once
 * (`{ plan: [{ operation, input }, ...], dryRun? }`), run by `./plan` with
 * the same rules as one operation. Only an operation that declares the `site`
 * door runs here; any other ID, an unknown one included, gets the same
 * not-found answer, so a caller learns nothing of operations it can't run.
 *
 * It then runs through the one run path every door uses
 * (`operations/run/run-operation`), as the caller:
 *
 * - its access is the run path's own check of the caller's permission, as
 *   that person for a CLI sign-in or an agent pass, and on the key's own
 *   grants for an API key, never its maker's;
 * - its approval rules are this door's: an act kept for a person runs only
 *   for a person's own sign-in (`domains/command-door/door-level`), and the
 *   one approval policy answers the rest (`domains/agent-access/policy`), as
 *   the caller its credential names, with the site's AI access level and
 *   lock and the site's environment read for this call. They are asked with
 *   the run's own level, raised by its input and target, and what its plan
 *   says it would change, before anything is changed. A run the policy
 *   sends to the approval page is held as an approval request on the site
 *   (`domains/agent-access/approvals`), holding the operation, the input as
 *   sent and the plan, and nothing else changes;
 * - what an agent's run changes on a live site is counted against what one
 *   agent may (`./count-changes`), once the rules let it go ahead or are about
 *   to hold it, and before either; past the limit it is refused;
 * - an operation on the caller's own approval requests is handed only the
 *   requests of the CLI credential's sign-in family, which the door read
 *   from the credential it resolved; an API key's call is handed none, and
 *   is refused;
 * - its Activity log row names the caller's credential, and every call that
 *   reaches an operation gets one, reads and refusals included, but a dry
 *   run, which changes nothing.
 *
 * The outcome is answered in the canonical envelopes: a run that went ahead
 * or a dry run's plan as an action's answer (`{ message, ... }`), a held run
 * and a long operation's started background run as accepted (`job` carries
 * the run's ID), and every other ending as the error it ended with.
 *
 * @module api/command-door/run
 * @experimental
 */
import { z } from "zod";

import { approvalsNotAvailable } from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import type { JsonValue } from "../../direct-api/types/jobs";
import {
  approvalRequestRef,
  type ApprovalRequests,
  type HoldRequest,
} from "../../domains/agent-access/approvals/approval-requests";
import type {
  ApprovalItem,
  ApprovalRequestRow,
} from "../../domains/agent-access/approvals/types";
import type {
  AgentChangeLimit,
  CountedRun,
} from "../../domains/agent-access/limits/agent-changes";
import { approvalAnswerOf } from "../../domains/agent-access/policy/approval-answer";
import {
  approvalGroupOf,
  cannotBeUndone,
} from "../../domains/agent-access/policy/approval-list";
import {
  decide,
  type PolicyAnswer,
  type PolicyEnvironment,
} from "../../domains/agent-access/policy/policy";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import {
  personOnlyRefusal,
  type CommandDoorCredentialKind,
} from "../../domains/command-door/door-level";
import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationApiKeysContext,
  RiskLevel,
} from "../../operations/definition";
import type { ListedOperation, OperationList } from "../../operations/list";
import type { OperationRunRecord } from "../../operations/long/runs";
import type { OperationRunActivity } from "../../operations/run/activity";
import type {
  ApprovalAnswer,
  ApprovalDecider,
  ApprovalQuestion,
} from "../../operations/run/approval";
import type {
  OperationApprovalsDependency,
  OperationRunDependencies,
  OperationRunOutcome,
  RunCaller,
  SiteHandles,
} from "../../operations/run/request";
import { respondAccepted, respondAction } from "../response-shapes";

import type { CommandDoorCaller } from "./authenticate";
import {
  changesTakenFor,
  countingRuns,
  oneRowPerLimit,
  runAsked,
  type TakeChanges,
} from "./count-changes";
import { PLAN_OPERATIONS } from "./discovery/document";
import type { CommandDoorSiteReads } from "./site-state";

/**
 * The one door this route runs operations through.
 *
 * @experimental
 */
export const DOOR = "site";

/**
 * A call's body: the operation's ID, its input as the operation's own
 * schema will parse it, and whether only its plan is asked for.
 */
const CommandDoorCallSchema = z
  .object({
    operation: z.string().min(1).max(200),
    input: z.unknown().optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();

/**
 * A plan's body: its operations in the order they run, each named as the
 * single form names one, and whether only their plans are asked for. How many
 * it holds is checked apart (`./plan`), so a plan of the wrong size is refused
 * naming the cap rather than as a body of the wrong shape; the door's body
 * limit bounds it before it is read.
 */
const CommandDoorPlanSchema = z
  .object({
    plan: z.array(
      z
        .object({
          operation: z.string().min(1).max(200),
          input: z.unknown().optional(),
        })
        .strict()
    ),
    dryRun: z.boolean().optional(),
  })
  .strict();

/**
 * A call's body, as parsed: one operation.
 *
 * @experimental
 */
export type CommandDoorCall = z.infer<typeof CommandDoorCallSchema>;

/**
 * A call's body, as parsed: a plan of several operations.
 *
 * @experimental
 */
export type CommandDoorPlanCall = z.infer<typeof CommandDoorPlanSchema>;

/**
 * Who a caller runs as through the door: the credential's kind, which the
 * AI access level is asked about; the run path's caller, which its access
 * check asks; the handle to the site's data as that caller; and where its
 * runs are recorded, naming the credential.
 *
 * @experimental
 */
export interface CommandDoorActor {
  readonly credential: CommandDoorCredentialKind;
  readonly caller: RunCaller;
  readonly site: SiteHandles;
  readonly activity: OperationRunActivity;
  /**
   * The API keys of the person the caller acts for, as an operation that
   * hands a secret over is handed them. Left out where the site makes none.
   */
  readonly apiKeys?: OperationApiKeysContext;
}

/** The credentials that are an agent's. */
const AGENT_CREDENTIALS: ReadonlySet<CommandDoorCredentialKind> = new Set([
  "agent-pass",
  "agent-key",
]);

/** What the door runs operations with. */
export interface CommandDoorRunDeps {
  /** The site's operation list: core's operations and each plugin's. */
  operations: () => Promise<OperationList>;
  /** Who an admitted caller runs as. */
  actorFor: (caller: CommandDoorCaller) => Promise<CommandDoorActor>;
  /**
   * The site's one run record, asked for once a call is admitted: a long operation's run is
   * recorded on it, and the jobs operations read and steer it.
   */
  runs: () => OperationRunRecord;
  /**
   * The site's approval requests, where a run that needs the approval page
   * is held. Absent, such a run is refused naming the page.
   */
  approvals?: () => ApprovalRequests;
}

/**
 * The read of the site's environment a run is asked about: the one the
 * caller answer makes (`./site-state`), asked once per call that reaches an
 * operation. A read that fails counts as an environment that could not be
 * read, which the approval policy treats as production.
 *
 * @experimental
 */
export interface CommandDoorEnvironmentRead {
  readonly siteState: Pick<CommandDoorSiteReads, "environment">;
}

/**
 * The AI access level in force for a call (Off under the lock), and whether
 * the AI lock holds it there.
 *
 * @experimental
 */
export interface CommandDoorAccess {
  readonly level: AIAccessLevel;
  readonly locked: boolean;
}

/** The policy's answer that a run waits for the approval page. */
type PageAnswer = Extract<PolicyAnswer, { kind: "approval-page" }>;

/**
 * What the door does with the policy's answer about a page-only operation:
 * a "run" becomes a wait for the approval page, on every site, staging and
 * preview included, so the page is the one way it runs; a wait for the page
 * stays one. Every refusal stays the refusal it is (AI access Off, above the
 * level, locked, any other reason): a run the policy refuses is never turned
 * into a request.
 */
function pageAnswerOf(
  question: ApprovalQuestion,
  answer: PolicyAnswer
): PolicyAnswer {
  if (!question.operation.pageOnly || answer.kind !== "run") return answer;
  const group = approvalGroupOf(question.operation.id, question.effects);
  return {
    kind: "approval-page",
    group,
    cannotBeUndone: cannotBeUndone(question.effects),
    reason:
      "This run waits for a person's approval on the approval page on every site.",
  };
}

/**
 * What the door does with a run the policy sends to the approval page:
 * hold it as a request, or (for an approved request's own run) let it go;
 * null where it can do neither, and the run is refused naming the page.
 *
 * @experimental
 */
export type OnPage = (
  question: ApprovalQuestion,
  answer: PageAnswer
) => Promise<ApprovalAnswer | null>;

/**
 * The door's approval rules for one call by a `credential` of this kind,
 * at the AI access level and lock read for it, on a site in `environment`:
 * an act kept for a person is refused to an agent or a key first, at every
 * level; the one approval policy answers the rest, with the credential's
 * kind as its caller, and a run it sends to the approval page is answered by
 * `onPage`, or refused naming the page where there is none.
 *
 * @experimental
 */
export function siteApprovals(
  credential: CommandDoorCredentialKind,
  access: CommandDoorAccess,
  environment: PolicyEnvironment,
  onPage: OnPage | null
): ApprovalDecider {
  return Object.freeze({
    decide(question: ApprovalQuestion): Promise<ApprovalAnswer> {
      const keptForPerson = personOnlyRefusal(credential, question.operation);
      if (keptForPerson !== null) {
        return Promise.resolve({ kind: "refuse", error: keptForPerson });
      }
      const answer = pageAnswerOf(
        question,
        decide({
          operation: {
            id: question.operation.id,
            level: question.level,
            effects: question.effects,
          },
          plan: question.plan,
          // The door's credential kinds are the policy's caller names.
          caller: credential,
          door: DOOR,
          environment,
          aiAccess: access.level,
          locked: access.locked,
        })
      );
      const otherwise = () =>
        approvalAnswerOf(answer, {
          command: question.operation.command,
          level: question.level,
          setting: access.level,
        });
      if (answer.kind === "approval-page" && question.operation.pageOnly) {
        // A page-only run the page can't take (no requests kept here, or a
        // caller whose run is never held, such as an API key) is refused:
        // it has no other way to run, so it never falls back to the
        // policy's own answer.
        const notAvailable = (): ApprovalAnswer => ({
          kind: "refuse",
          error: approvalsNotAvailable(
            question.operation.command,
            question.level,
            DOOR
          ),
        });
        if (onPage === null) return Promise.resolve(notAvailable());
        return onPage(question, answer).then(held => held ?? notAvailable());
      }
      if (answer.kind === "approval-page" && onPage !== null) {
        return onPage(question, answer).then(held => held ?? otherwise());
      }
      return Promise.resolve(otherwise());
    },
  });
}

/**
 * The door's rules for the server's run of an approved request, as its
 * caller (`domains/agent-access/approvals/run-approved`): the same rules,
 * asked again at the site's level, lock and environment as they are now,
 * but a run that needs the approval page goes ahead when its plan is one the
 * page approved, by fingerprint (`approved`), and is refused naming the page
 * otherwise. A dry run, which changes nothing, may be shown its plan. The run
 * path binds each such run to its approved plan too, so the two agree.
 *
 * @experimental
 */
export function approvedRunApprovals(
  credential: CommandDoorCredentialKind,
  access: CommandDoorAccess,
  environment: PolicyEnvironment,
  approved: readonly string[]
): ApprovalDecider {
  const fingerprints = new Set(approved);
  return siteApprovals(credential, access, environment, question =>
    Promise.resolve(
      question.dryRun ||
        (question.heldPlan !== null &&
          fingerprints.has(question.heldPlan.fingerprint))
        ? { kind: "run" }
        : null
    )
  );
}

/**
 * The approval page's answer for a call of `caller`, whose body named
 * `input`, at the site whose own origin is `origin`: a dry run, which holds
 * nothing, may be shown its plan; a run is held as an approval request on
 * the site, holding the operation, the input as sent and the plan, and
 * answered with the request. Only a CLI credential's run is held: a key's
 * never reaches the page, and is refused naming it should one. Nor is the
 * run of an operation that takes a secret input (a provider's key): the
 * request would keep the secret in the site's records until it is decided,
 * so such a run is refused naming the page instead, and nothing is kept. What
 * the run changes is counted (`take`) before it is held.
 */
function holdAtPage(
  caller: CommandDoorCaller,
  input: unknown,
  environment: PolicyEnvironment,
  origin: string,
  approvals: () => ApprovalRequests,
  op: ListedOperation,
  take: TakeChanges
): OnPage {
  return async (question, answer) => {
    if (question.dryRun) return { kind: "run" };
    if ((op.secretInputs ?? []).length > 0) return null;
    if (caller.kind !== "cli" || question.heldPlan === null) return null;
    const asked: HoldRequest = {
      caller: heldCallerOf(caller.credential),
      door: DOOR,
      environment,
      items: [
        approvalItemOf(
          question.operation,
          input,
          question.heldPlan,
          question.level,
          answer
        ),
      ],
    };
    const held = await holdCounted(approvals(), asked, take, [
      runAsked(op, question),
    ]);
    return "uncounted" in held
      ? { kind: "refuse", error: held.uncounted }
      : { kind: "hold", approval: approvalRequestRef(held.request, origin) };
  };
}

/**
 * Holds `asked`, what `runs` change counted right before a new request is
 * made: the request, or why they may not be counted, with nothing held. Asking
 * again for what waits already is not counted, since it makes no new request;
 * and where an identical request is made at the same moment, the one answered
 * with the other's gives its count back.
 *
 * @experimental
 */
export async function holdCounted(
  approvals: ApprovalRequests,
  asked: HoldRequest,
  take: TakeChanges,
  runs: readonly CountedRun[]
): Promise<
  { readonly request: ApprovalRequestRow } | { readonly uncounted: CliError }
> {
  const refused: { by: CliError | null } = { by: null };
  try {
    const request = await approvals.hold(asked, async () => {
      const taken = await take(runs, "once-approved");
      if (taken.error !== null) {
        refused.by = taken.error;
        throw taken.error;
      }
      return taken.giveBack;
    });
    return { request };
  } catch (error) {
    if (refused.by !== null && error === refused.by) {
      return { uncounted: refused.by };
    }
    throw error;
  }
}

/**
 * The caller an approval request names for a run held from the CLI
 * credential `credential`: its kind, its own id, its sign-in family, its
 * person, and the agent and machine it was made for. One answer for a run
 * held alone and for a plan held as one request.
 *
 * @experimental
 */
export function heldCallerOf(
  credential: Extract<CommandDoorCaller, { kind: "cli" }>["credential"]
): HoldRequest["caller"] {
  return {
    kind: credential.purpose === "agent-pass" ? "agent-pass" : "cli-sign-in",
    credentialId: credential.credentialId,
    familyId: credential.familyId,
    personId: credential.userId,
    agentName: credential.agentName,
    machine: credential.machine,
  };
}

/**
 * One held run as an approval request keeps it: the operation, the input as
 * the call sent it, the plan it was asked about (`held`), its level, and where
 * the approval page places it (`page`). One answer for a run held alone and for
 * each operation of a plan held as one request.
 *
 * @experimental
 */
export function approvalItemOf(
  operation: Pick<
    ApprovalQuestion["operation"],
    "id" | "command" | "handsOver"
  >,
  input: unknown,
  held: NonNullable<ApprovalQuestion["heldPlan"]>,
  level: RiskLevel,
  page: Pick<PageAnswer, "cannotBeUndone" | "group">
): ApprovalItem {
  return {
    operation: operation.id,
    command: operation.command,
    // The body is JSON, so its input is too. Left out where the call sent
    // none, so the approved run is asked without one, as this call was: a
    // default in the operation's schema applies to a missing input, not to
    // `null`.
    ...(input === undefined ? {} : { input: input as JsonValue }),
    planId: held.id,
    fingerprint: held.fingerprint,
    level,
    cannotBeUndone: page.cannotBeUndone,
    group: page.group,
    steps: held.steps,
    summary: held.summary,
    // A run that hands a secret over: the request holds this item alone, and
    // only its page decision may run it.
    ...(operation.handsOver ? { handsOver: true as const } : {}),
  };
}

/**
 * The caller's own approval requests, as the run path hands them to the operations that read
 * and withdraw them: held to the sign-in family of the CLI credential the door resolved (a
 * sign-in's own, shared by the agent passes made from it), never to anything the body names.
 * None for an API key, which makes no request, nor where the site keeps none.
 */
function ownApprovalsOf(
  caller: CommandDoorCaller,
  origin: string,
  approvals: (() => ApprovalRequests) | undefined
): { approvals?: OperationApprovalsDependency } {
  if (caller.kind !== "cli" || approvals === undefined) return {};
  return {
    approvals: {
      requests: approvals(),
      familyId: caller.credential.familyId,
      origin,
    },
  };
}

/**
 * The site's environment for this call, or `unknown` where it can't be read.
 *
 * @experimental
 */
export async function environmentOf(
  deps: CommandDoorEnvironmentRead
): Promise<PolicyEnvironment> {
  try {
    return await deps.siteState.environment();
  } catch {
    return "unknown";
  }
}

/**
 * The answer to an ID that names no operation this door runs.
 *
 * @experimental
 */
export function noSuchOperation(asked: string): NextlyError {
  return NextlyError.notFound({
    message: "No operation by that ID runs through this door.",
    logContext: { reason: "command-door-unknown-operation", asked },
  });
}

/**
 * The call's body, parsed as one of its two forms (strict, so a body mixing
 * them is neither), or the refusal naming both. The route reads it once and
 * runs one operation (`runAtCommandDoor`) or a plan (`./plan`).
 *
 * @experimental
 */
export async function commandDoorCallOf(
  req: Request
): Promise<CommandDoorCall | CommandDoorPlanCall> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = undefined;
  }
  const parsed = z
    .union([CommandDoorCallSchema, CommandDoorPlanSchema])
    .safeParse(body);
  if (parsed.success) return parsed.data;
  throw NextlyError.invalidInput({
    // The plan's bounds from the one place that states them, which the
    // discovery document and the plan's own refusals read too.
    message: `The body must be JSON naming an operation and its input: { "operation": "<id>", "input": { ... }, "dryRun": false }; or a plan of ${PLAN_OPERATIONS.least} to ${PLAN_OPERATIONS.most} of them, approved once: { "plan": [{ "operation": "<id>", "input": { ... } }, ...], "dryRun": false }.`,
    logContext: {
      reason: "command-door-body",
      issues: parsed.error.issues.map(issue => issue.path.join(".")),
    },
  });
}

/**
 * A refusal as the door answers it: with its own status where its code
 * names one, else as a refusal of the caller (`FORBIDDEN`'s status), its
 * code and message kept. A run refused before anything was changed asks the
 * caller to fix something named, which is what a 403 says; the command
 * line's own refusal codes name no HTTP status of their own. One with a
 * status says in its data that the run was refused, since a run that failed
 * can end with the same code, and the command line ends with another exit code.
 *
 * @experimental
 */
export function refusalOf(error: unknown): NextlyError {
  if (!NextlyError.is(error)) return NextlyError.forbidden();
  // The command line's reading of one of Nextly's own errors: that error goes
  // out, with what it says for a program, such as when to try again.
  const { cause } = error;
  const own = NextlyError.is(cause) && cause.code === error.code ? cause : null;
  if (own !== null || Object.hasOwn(NEXTLY_ERROR_STATUS, error.code)) {
    const said = own ?? error;
    return new NextlyError({
      code: said.code,
      publicMessage: said.publicMessage,
      publicData: { ...said.publicData, runRefused: true },
      statusCode: said.statusCode,
      ...(said.messageKey === undefined ? {} : { messageKey: said.messageKey }),
      logContext: said.logContext,
      cause: said,
    });
  }
  return new NextlyError({
    code: error.code,
    publicMessage: error.publicMessage,
    statusCode: NEXTLY_ERROR_STATUS.FORBIDDEN,
    logContext: error.logContext,
    cause: error,
  });
}

/**
 * Bad input or a failure as the door answers it: the error it ended with
 * where that is one of Nextly's, which carries its own status and a message
 * safe to send; anything else, such as what an operation's own code threw,
 * as an internal error, its detail kept for the log.
 *
 * @experimental
 */
export function failureOf(error: unknown): NextlyError {
  if (NextlyError.is(error)) return error;
  return NextlyError.internal({
    ...(error instanceof Error ? { cause: error } : {}),
    logContext: { reason: "command-door-run-failed" },
  });
}

/**
 * The outcome of a run of `op` as the door answers it. A run that went
 * ahead, a dry run's plan and a held run are an action's answer, naming the
 * operation and how it ended; a refusal, bad input and a failure are the
 * error each ended with.
 */
function answerOf(op: ListedOperation, outcome: OperationRunOutcome): Response {
  const words = `\`nextly ${op.command.join(" ")}\``;
  const ended = {
    operation: op.id,
    status: outcome.status,
    exitCode: outcome.exitCode,
    ...(outcome.plan === undefined ? {} : { plan: outcome.plan }),
  };
  switch (outcome.status) {
    case "done":
      // Only the result goes out, never `outcome.handOver`: a secret a run
      // handed over is for the approving person's page alone.
      return respondAction(`Ran ${words}.`, {
        ...ended,
        result: outcome.result,
        // A list's page, so the command line can ask for the next one as it does on this machine.
        ...(outcome.page === undefined ? {} : { page: outcome.page }),
        // The run a jobs command read or steered, as this machine's document carries it.
        ...(outcome.job === undefined ? {} : { job: outcome.job }),
      });
    case "planned":
      return respondAction(`Planned ${words}. Nothing was changed.`, {
        ...ended,
        ...(outcome.result === null ? {} : { result: outcome.result }),
      });
    case "held":
      // Accepted, not yet acted on: a run held for a person's approval.
      return respondAccepted(`${words} waits for a person's approval.`, {
        ...ended,
        approval: outcome.approval,
      });
    case "started":
      // Accepted and under way: a long operation's background run, followed by its ID.
      return respondAccepted(`${words} runs in the background.`, {
        ...ended,
        job: outcome.job,
      });
    case "refused":
      throw refusalOf(outcome.error);
    case "invalid":
    case "failed":
      throw failureOf(outcome.error);
  }
}

/**
 * What the run path is handed for a run through this door as `actor`, beside
 * its approval rules: where its runs are recorded, the site's data as the
 * caller, the site's run record, the caller's own approval requests and the
 * person's API keys where the door gives them. One answer for one operation
 * and for each operation of a plan.
 *
 * @experimental
 */
export function runDependenciesOf(
  actor: CommandDoorActor,
  list: OperationList,
  caller: CommandDoorCaller,
  origin: string,
  deps: CommandDoorRunDeps
): Omit<OperationRunDependencies, "approval"> {
  return {
    activity: actor.activity,
    site: actor.site,
    runs: { record: deps.runs(), operations: list.operations },
    ...ownApprovalsOf(caller, origin, deps.approvals),
    ...(actor.apiKeys === undefined ? {} : { apiKeys: actor.apiKeys }),
  };
}

/**
 * Counts further calls against the caller's own limits, throwing the refusal
 * where they have no room: a plan of N operations counts as N calls, its first
 * counted when the door admitted the call.
 *
 * @experimental
 */
export type SpendCalls = (calls: number) => Promise<void>;

/**
 * Who a call runs as and under what, as the door admitted it: the caller, the
 * AI access level and lock read for this call, the site's own origin (where
 * the approval page's links point), and what the door runs with.
 *
 * @experimental
 */
export interface CommandDoorCallContext {
  readonly caller: CommandDoorCaller;
  readonly access: CommandDoorAccess;
  readonly origin: string;
  readonly deps: CommandDoorRunDeps & CommandDoorEnvironmentRead;
  /** What agents may change, counted before a run goes ahead or is held. */
  readonly changes: AgentChangeLimit;
}

/**
 * Run the one operation `call` names, as the context's caller, and answer how
 * it ended.
 *
 * @experimental
 */
export async function runAtCommandDoor(
  call: CommandDoorCall,
  context: CommandDoorCallContext
): Promise<Response> {
  const { caller, access, origin, deps, changes } = context;
  const list = await deps.operations();
  const op = list.byId(call.operation);
  if (op === undefined || !op.doors.includes(DOOR)) {
    throw noSuchOperation(call.operation);
  }
  const actor = await deps.actorFor(caller);
  const environment = await environmentOf(deps);
  const take = changesTakenFor({
    caller,
    credential: actor.credential,
    environment,
    changes,
  });
  const outcome = await list.run(
    {
      operation: op.id,
      input: call.input,
      door: DOOR,
      caller: actor.caller,
      byAgent: AGENT_CREDENTIALS.has(actor.credential),
      ...(call.dryRun === true ? { dryRun: true } : {}),
    },
    {
      approval: countingRuns(
        siteApprovals(
          actor.credential,
          access,
          environment,
          deps.approvals === undefined
            ? null
            : holdAtPage(
                caller,
                call.input,
                environment,
                origin,
                deps.approvals,
                op,
                take
              )
        ),
        op,
        take
      ),
      ...runDependenciesOf(actor, list, caller, origin, deps),
      activity: oneRowPerLimit(actor.activity, { caller, changes }),
    }
  );
  return answerOf(op, outcome);
}
