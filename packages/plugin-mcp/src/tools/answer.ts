/**
 * How the review tools act for their caller and answer them, written once for all of them.
 *
 * ## For whom each call is made
 *
 * Every call to `ctx.services.workflows` names the request's own user (`{ as: "user" }`) and the
 * key's scope where the request arrived on one, so the service judges the person or the key and
 * never the plugin: no call is made as the system, and none bypasses the access check. A request
 * with no user is refused before anything is asked. For an AI app, each call is made as the
 * person who allowed it, held to what they allowed, once its pass is found to stand
 * ({@link asCaller}).
 *
 * ## What an answer may carry
 *
 * The prose of a result (`content`) is a constant sentence per tool. Review state carries text
 * people wrote: a comment, a stage's label, a title. A model reading a tool result cannot tell an
 * instruction the server wrote from one that arrived inside a value, so nothing stored is ever
 * interpolated into prose: the data travels as `structuredContent`, beside it.
 *
 * ## What a refusal may carry
 *
 * The protocol library catches whatever a tool throws and answers with the thrown message as the
 * result's text. A message from a driver or a bug can carry SQL, a path or a value, so no error
 * leaves a tool by being thrown: a `NextlyError` is answered with its public JSON, which is what
 * the REST routes send and never carries its log context, and anything else with one constant
 * sentence. The original is written to the plugin's log under the id the answer names.
 *
 * @module tools/answer
 */
import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  NextlyError,
  type PluginRouteContext,
  type ServiceOpts,
} from "@nextlyhq/plugin-sdk";

/**
 * What the review tools take from the request's context: who is asking, the service they ask
 * through, and where an unexpected failure is logged. Narrower than the route context so that
 * what a tool depends on is stated, and a test can hand it exactly that.
 */
export type ToolCaller = Pick<
  PluginRouteContext,
  "user" | "authenticatedScope" | "agent" | "logger"
> & {
  services: Pick<PluginRouteContext["services"], "workflows">;
};

/** The sentence an answer carries for a failure that is not a deliberate refusal. */
export const INTERNAL_ERROR_TEXT =
  "The request failed with an internal error. Nothing in this answer came from the error itself; the server's log has the detail.";

/** The sentence an answer carries for a deliberate refusal; the reason is in `structuredContent`. */
export const REFUSED_TEXT =
  "The request was refused. `structuredContent.error` says why, as data: its `code` is the reason, and its `data` names what was refused.";

/** A result carrying `data`, with the tool's own constant sentence as its prose. */
export function answered<T extends object>(
  sentence: string,
  data: T
): CallToolResult {
  return {
    content: [{ type: "text", text: sentence }],
    structuredContent: { ...data },
  };
}

/**
 * The call frames of `error`'s stack (`    at …` lines): where it was thrown, without the
 * message line V8 puts first, which can quote a secret.
 */
function callFramesOf(error: Error): string[] {
  return (error.stack ?? "")
    .split("\n")
    .filter(line => /^\s+at\s/.test(line))
    .map(line => line.trim());
}

/**
 * A refusal for whatever `error` is: the public JSON of a `NextlyError`, or one constant sentence
 * for anything else, logged with the id the answer names so an operator can find it.
 */
function refused(logger: ToolCaller["logger"], error: unknown): CallToolResult {
  const requestId = randomUUID();
  if (NextlyError.is(error)) {
    return {
      content: [{ type: "text", text: REFUSED_TEXT }],
      structuredContent: { error: error.toResponseJSON(requestId) },
      isError: true,
    };
  }
  // Logged by kind and by where it was thrown, never by what it says: a driver's or a network
  // error's message can quote a connection string or a token, and a stack's first line repeats
  // that message, so only its call frames are kept. A thrown value that is not an Error is
  // named by its type alone, for the same reason.
  logger.error("@nextlyhq/plugin-mcp: a tool failed", {
    requestId,
    error:
      error instanceof Error
        ? { name: error.name, frames: callFramesOf(error) }
        : { type: typeof error },
  });
  return {
    content: [{ type: "text", text: INTERNAL_ERROR_TEXT }],
    // Core's own internal error, serialised as the REST routes serialise it, so the shape and
    // the generic public message are core's rather than a second copy of them here.
    structuredContent: {
      error: NextlyError.internal().toResponseJSON(requestId),
    },
    isError: true,
  };
}

/** Who one call is made as: the user, and the scope that travels with them where there is one. */
export type CallIdentity = Pick<ServiceOpts, "authenticatedScope"> & {
  user: NonNullable<ServiceOpts["user"]>;
};

/**
 * Does `work` as the request's caller. For an AI app that is the person behind its pass, which
 * is asked again here, before every call and not once for a request; for any other caller, the
 * user and key the request came with. The one place a tool learns whom it works for, so the test
 * over every served tool holds each of them to it.
 *
 * @throws `AUTH_REQUIRED` for a request with no user, before `work` runs: answering for nobody
 *   would be answering with no access check at all
 */
export async function asCaller<T>(
  {
    agent,
    user,
    authenticatedScope,
  }: Pick<ToolCaller, keyof CallIdentity | "agent">,
  work: (as: CallIdentity) => Promise<T>
): Promise<T> {
  if (agent !== undefined) return agent.asPerson(work);
  if (!user) {
    throw NextlyError.authRequired({
      logContext: { reason: "mcp-tool-without-user" },
    });
  }
  // A key is judged on its own grants, never its owner's: the scope travels with the user.
  return work({ user, ...(authenticatedScope ? { authenticatedScope } : {}) });
}

/**
 * Answers with what `work` returns for the request's caller ({@link asCaller}), or with the
 * refusal for whatever it threw.
 */
export async function forCaller(
  caller: ToolCaller,
  work: (opts: ServiceOpts) => Promise<CallToolResult>
): Promise<CallToolResult> {
  try {
    return await asCaller(caller, as => work({ as: "user", ...as }));
  } catch (error) {
    return refused(caller.logger, error);
  }
}

/**
 * Answers with what `work` returns, or with the refusal for whatever it threw: the one way every
 * tool answers a failure, so none lets the protocol library put a thrown message in front of the
 * agent. For a tool that asks nothing of the workflows service (`get_initial_context`).
 */
export async function answering(
  logger: ToolCaller["logger"],
  work: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    return refused(logger, error);
  }
}
