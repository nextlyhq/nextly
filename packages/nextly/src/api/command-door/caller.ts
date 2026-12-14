/**
 * `GET {api}/command/caller`: who the command door takes a call's bearer
 * token to be, so the command line can name, before it sends anything else,
 * who it acts as on a live site.
 *
 * It answers the person the credential acts for, by the same lookup a run's
 * refusal names them with (`./site-actor`), the kind of credential, and for
 * an agent pass the agent's name. It changes nothing, records nothing and
 * never returns a token.
 *
 * @module api/command-door/caller
 * @experimental
 */
import { respondData } from "../response-shapes";

import type { CommandDoorCaller } from "./authenticate";
import type { CommandDoorRunDeps } from "./run";

/**
 * The caller path's segments under the site's API path.
 *
 * @experimental
 */
const CALLER_PATH = ["command", "caller"] as const;

/** How the answer names an agent pass whose agent gave no name. */
const UNNAMED_AGENT = "an agent";

/** Whether `params` names the caller path. */
export function isCallerPath(params: readonly string[]): boolean {
  return (
    params.length === CALLER_PATH.length &&
    CALLER_PATH.every((segment, index) => params[index] === segment)
  );
}

/** The agent an agent pass is for, by its name; null for any other caller. */
function agentOf(caller: CommandDoorCaller): string | null {
  if (caller.kind !== "cli" || caller.credential.purpose !== "agent-pass") {
    return null;
  }
  return caller.credential.agentName ?? UNNAMED_AGENT;
}

/**
 * The answer naming who `caller` is: `{ person: { id, name }, credential,
 * agent }`.
 *
 * @experimental
 */
export async function callerAnswer(
  caller: CommandDoorCaller,
  deps: Pick<CommandDoorRunDeps, "actorFor">
): Promise<Response> {
  const actor = await deps.actorFor(caller);
  const person =
    actor.caller.kind === "person"
      ? { id: actor.caller.person.id, name: actor.caller.person.name }
      : null;
  return respondData({
    person,
    credential: actor.credential,
    agent: agentOf(caller),
  });
}
