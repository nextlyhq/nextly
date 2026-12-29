/**
 * The answers the adapter gives in place of a tool's own: a Tasks request
 * refused, a background run that failed, and a call that waits for the
 * approval page.
 *
 * @module refused-and-task-answers
 */
import {
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
} from "@modelcontextprotocol/server";
import { NextlyError } from "nextly/errors";

import { APPROVAL_PAGE_NEXT, approvalPageRefusal } from "./approvals";
import { errorAnswer, logSafely, newRequestId } from "./errors";
import { declaresTasks, TASKS_EXTENSION } from "./jobs";
import type { OperationJob } from "./operation";
import type { ServedTool, ToolBinding } from "./tool-set-types";

/**
 * This call's request ID: the door's, or a fresh one when the door gives none,
 * gives something that isn't text, or throws. The door's function runs before
 * anything can be answered, so a throw from it, or a value the answer can't
 * write, would reach the protocol library, which sends the thrown message to
 * the agent.
 */
export function requestIdFor(binding: ToolBinding<unknown>): string {
  try {
    const given: unknown = binding.requestId?.();
    return typeof given === "string" ? given : newRequestId();
  } catch {
    return newRequestId();
  }
}

/**
 * Refuses a Tasks request whose own `_meta` envelope doesn't declare the
 * extension, as the extension has a server answer one: Missing Required
 * Client Capability, naming the extension the request would need. An app
 * that didn't declare it follows its long runs through the status and
 * cancel tools instead.
 */
export function refuseUndeclared(envelope: unknown, method: string): void {
  if (!declaresTasks(envelope)) {
    throw new MissingRequiredClientCapabilityError(
      { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
      `${method} needs the Tasks extension declared on the request.`
    );
  }
}

/**
 * The refusal of a task this caller can't follow: one that doesn't exist and
 * one they may not see get the same answer, as unknown tools do.
 */
export function unknownTask(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    "Unknown task. Use the `taskId` this server gave when the task started."
  );
}

/**
 * The refusal of a Tasks request whose status or cancel run failed with
 * `error`: a run the engine won't show this caller, or that doesn't exist,
 * is an unknown task; anything else is logged, by its code only.
 */
export function taskRefusal(
  error: unknown,
  binding: ToolBinding<unknown>,
  tool: string
): ProtocolError {
  if (
    NextlyError.is(error) &&
    (error.statusCode === 403 || error.statusCode === 404)
  ) {
    return unknownTask();
  }
  logSafely(
    binding.logger,
    "@nextlyhq/plugin-mcp: a run's status or cancel operation failed",
    { tool, ...(NextlyError.is(error) ? { code: error.code } : {}) }
  );
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    "The task's state couldn't be read. Try again in a moment."
  );
}

/**
 * A failed run's outcome: the tool error its call would have answered had
 * the run failed at once, with the engine's code and words, bounded, in the
 * error answer every refused call gets. The Tasks extension has a run that
 * ran and failed reported this way, as a completed task, and keeps a failed
 * task for a fault of the protocol itself.
 */
export function failedRunAnswer(
  binding: ToolBinding<unknown>,
  tool: ServedTool,
  job: OperationJob
): CallToolResult {
  return errorAnswer(
    new NextlyError({
      code: cut(
        job.failure?.code ?? "INTERNAL_ERROR",
        MAX_FAILURE_CODE_CHARACTERS
      ),
      publicMessage: cut(
        job.failure?.message ?? "The background run failed.",
        MAX_FAILURE_MESSAGE_CHARACTERS
      ),
    }),
    {
      requestId: requestIdFor(binding),
      logger: binding.logger,
      tool: tool.name,
    }
  );
}

/**
 * The most characters a failed run's message and code hold in its tool
 * error. The engine's failure can carry anything a run met, and a task's
 * answer passes no answer cap, so each is bounded here.
 */
const MAX_FAILURE_MESSAGE_CHARACTERS = 1_000;
const MAX_FAILURE_CODE_CHARACTERS = 100;

/** `text`, cut to `max` characters with an ellipsis when it is longer. */
function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The answer to a call, by `name`, of an operation that needs the approval
 * page, on a door that withholds them: refused before anything runs, saying
 * where it can be done instead.
 */
export function approvalPageAnswer(
  binding: ToolBinding<unknown>,
  name: string
): CallToolResult {
  return errorAnswer(approvalPageRefusal(), {
    requestId: requestIdFor(binding),
    logger: binding.logger,
    tool: name,
    next: APPROVAL_PAGE_NEXT,
  });
}
