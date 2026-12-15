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
 *   says it would change, before anything is changed;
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

import { approvalAnswerOf } from "../../domains/agent-access/policy/approval-answer";
import {
  decide,
  type PolicyEnvironment,
} from "../../domains/agent-access/policy/policy";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import {
  personOnlyRefusal,
  type CommandDoorCredentialKind,
} from "../../domains/command-door/door-level";
import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";
import type { ListedOperation, OperationList } from "../../operations/list";
import type { OperationRunRecord } from "../../operations/long/runs";
import type { OperationRunActivity } from "../../operations/run/activity";
import type {
  ApprovalAnswer,
  ApprovalDecider,
  ApprovalQuestion,
} from "../../operations/run/approval";
import type {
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

/**
 * The door's approval rules for one call by a `credential` of this kind,
 * at the AI access level and lock read for it, on a site in `environment`:
 * an act kept for a person is refused to an agent or a key first, at every
 * level; the one approval policy answers the rest, with the credential's
 * kind as its caller.
 */
function commandDoorApprovals(
  credential: CommandDoorCredentialKind,
  access: CommandDoorAccess,
  environment: PolicyEnvironment
): ApprovalDecider {
  return Object.freeze({
    decide(question: ApprovalQuestion): Promise<ApprovalAnswer> {
      const keptForPerson = personOnlyRefusal(credential, question.operation);
      if (keptForPerson !== null) {
        return Promise.resolve({ kind: "refuse", error: keptForPerson });
      }
      return Promise.resolve(
        approvalAnswerOf(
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
          }),
          {
            command: question.operation.command,
            level: question.level,
            setting: access.level,
          }
        )
      );
    },
  });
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
  const outcome = await list.run(
    {
      operation: op.id,
      input: call.input,
      door: DOOR,
      caller: actor.caller,
      ...(call.dryRun === true ? { dryRun: true } : {}),
    },
    {
      approval: commandDoorApprovals(actor.credential, access, environment),
      activity: actor.activity,
      site: actor.site,
      runs: { record: deps.runs(), operations: list.operations },
    }
  );
  return answerOf(op, outcome);
}
