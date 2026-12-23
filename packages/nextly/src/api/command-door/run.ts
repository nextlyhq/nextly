/**
 * Running an operation through the command door, once the door has admitted
 * its caller.
 *
 * The call's body names the operation, its input and whether only its plan
 * is asked for (`{ operation, input, dryRun? }`), parsed here at the
 * boundary. Only an operation that declares the `site` door runs here; any
 * other ID, an unknown one included, gets the same not-found answer, so a
 * caller learns nothing of operations it can't run.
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

import { acceptedOwnOrigin } from "../../auth/csrf/validate";
import { approvalsNotAvailable } from "../../cli/errors/areas/operations";
import type { JsonValue } from "../../direct-api/types/jobs";
import {
  approvalRequestRef,
  type ApprovalRequests,
} from "../../domains/agent-access/approvals/approval-requests";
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
  OperationSiteFacts,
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
  OperationRunOutcome,
  RunCaller,
  SiteHandles,
} from "../../operations/run/request";
import { respondAccepted, respondAction } from "../response-shapes";

import type { CommandDoorCaller } from "./authenticate";
import type { CommandDoorSiteReads } from "./site-state";

/** The one door this route runs operations through. */
const DOOR = "site";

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

/** A call's body, as parsed. */
type CommandDoorCall = z.infer<typeof CommandDoorCallSchema>;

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
  /**
   * The site's schema and setup facts, as an operation that declares it
   * reads them is handed them. Left out where the site gives none.
   *
   * @experimental
   */
  readonly siteFacts?: OperationSiteFacts;
}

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
 */
type OnPage = (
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
 */
function siteApprovals(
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
 * so such a run is refused naming the page instead, and nothing is kept.
 */
function holdAtPage(
  caller: CommandDoorCaller,
  input: unknown,
  environment: PolicyEnvironment,
  origin: string,
  approvals: () => ApprovalRequests,
  takesSecret: boolean
): OnPage {
  return async (question, answer) => {
    if (question.dryRun) return { kind: "run" };
    if (takesSecret) return null;
    if (caller.kind !== "cli" || question.heldPlan === null) return null;
    const { credential } = caller;
    const request = await approvals().hold({
      caller: {
        kind:
          credential.purpose === "agent-pass" ? "agent-pass" : "cli-sign-in",
        credentialId: credential.credentialId,
        familyId: credential.familyId,
        personId: credential.userId,
        agentName: credential.agentName,
        machine: credential.machine,
      },
      door: DOOR,
      environment,
      items: [
        {
          operation: question.operation.id,
          command: question.operation.command,
          // The body is JSON, so its input is too. Left out where the call
          // sent none, so the approved run is asked without one, as this call
          // was: a default in the operation's schema applies to a missing
          // input, not to `null`.
          ...(input === undefined ? {} : { input: input as JsonValue }),
          planId: question.heldPlan.id,
          fingerprint: question.heldPlan.fingerprint,
          level: question.level,
          cannotBeUndone: answer.cannotBeUndone,
          group: answer.group,
          steps: question.heldPlan.steps,
          summary: question.heldPlan.summary,
          // A run that hands a secret over: the request holds this item
          // alone, and only its page decision may run it.
          ...(question.operation.handsOver ? { handsOver: true as const } : {}),
        },
      ],
    });
    return { kind: "hold", approval: approvalRequestRef(request, origin) };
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

/** The site's environment for this call, or `unknown` where it can't be read. */
async function environmentOf(
  deps: CommandDoorEnvironmentRead
): Promise<PolicyEnvironment> {
  try {
    return await deps.siteState.environment();
  } catch {
    return "unknown";
  }
}

/** The answer to an ID that names no operation this door runs. */
function noSuchOperation(asked: string): NextlyError {
  return NextlyError.notFound({
    message: "No operation by that ID runs through this door.",
    logContext: { reason: "command-door-unknown-operation", asked },
  });
}

/** The call's body, parsed, or the refusal naming what is wrong with it. */
async function callOf(req: Request): Promise<CommandDoorCall> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = undefined;
  }
  const parsed = CommandDoorCallSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw NextlyError.invalidInput({
    message:
      'The body must be JSON naming an operation and its input: { "operation": "<id>", "input": { ... }, "dryRun": false }.',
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
 * line's own refusal codes name no HTTP status of their own.
 */
function refusalOf(error: unknown): NextlyError {
  if (!NextlyError.is(error)) return NextlyError.forbidden();
  if (Object.hasOwn(NEXTLY_ERROR_STATUS, error.code)) return error;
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
 */
function failureOf(error: unknown): NextlyError {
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
      return respondAction(`Planned ${words}. Nothing was changed.`, ended);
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
 * Run the operation `req`'s body names, as `caller`, with the site's AI
 * access level and lock read for this call (`access`), and answer how it
 * ended.
 *
 * @experimental
 */
export async function runAtCommandDoor(
  req: Request,
  caller: CommandDoorCaller,
  access: CommandDoorAccess,
  deps: CommandDoorRunDeps & CommandDoorEnvironmentRead
): Promise<Response> {
  const call = await callOf(req);
  const list = await deps.operations();
  const op = list.byId(call.operation);
  if (op === undefined || !op.doors.includes(DOOR)) {
    throw noSuchOperation(call.operation);
  }
  const actor = await deps.actorFor(caller);
  const environment = await environmentOf(deps);
  const origin = acceptedOwnOrigin(req);
  const outcome = await list.run(
    {
      operation: op.id,
      input: call.input,
      door: DOOR,
      caller: actor.caller,
      ...(call.dryRun === true ? { dryRun: true } : {}),
    },
    {
      approval: siteApprovals(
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
              (op.secretInputs ?? []).length > 0
            )
      ),
      activity: actor.activity,
      site: actor.site,
      runs: { record: deps.runs(), operations: list.operations },
      ...ownApprovalsOf(caller, origin, deps.approvals),
      ...(actor.apiKeys === undefined ? {} : { apiKeys: actor.apiKeys }),
      ...(actor.siteFacts === undefined
        ? {}
        : { siteFacts: actor.siteFacts }),
    }
  );
  return answerOf(op, outcome);
}
