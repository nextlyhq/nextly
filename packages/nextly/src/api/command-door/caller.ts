/**
 * `GET {api}/command/caller`: who the command door takes a call's bearer
 * token to be, so the command line can name, before it sends anything else,
 * who it acts as on a live site.
 *
 * It answers the person the credential acts for, by the same lookup a run's
 * refusal names them with (`./site-actor`), the kind of credential, and for
 * an agent pass or a key marked as an agent's the agent's name; then the site's environment, whether it is
 * held and its schema version (`./site-state`), which the command line names
 * on the run's target line. Those three are what the site shows, never what
 * it decides with: one that can't be read is left out of the answer and
 * logged on the site, and the caller is still told who they are. An older
 * site answers without them, and the command line leaves out what it is not
 * told. It changes nothing, records nothing and never returns a token.
 *
 * @module api/command-door/caller
 * @experimental
 */
import { AGENT_KEY_AGENT } from "../../domains/agent-access/caller/agent-key";
import type { CommandDoorCredentialKind } from "../../domains/command-door/door-level";
import { respondData } from "../response-shapes";

import type { CommandDoorCaller } from "./authenticate";
import type { CommandDoorRunDeps } from "./run";
import type { CommandDoorSiteReads } from "./site-state";

/**
 * What the caller answer reads of the running site: its environment, held
 * state and schema version, each on its own (`./site-state`).
 *
 * @experimental
 */
export interface CommandDoorSiteStateDeps {
  siteState: CommandDoorSiteReads;
}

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

/**
 * The agent a call is made by, by its name; null for a person's own call.
 *
 * Read from `credential`, the kind the site's actor lookup (`./site-actor`)
 * gave the call, so this answer and the policy that holds the run name the
 * same callers as agents: an agent pass by the agent it was made for, and a
 * key an admin marked as an agent's by the name its runs are recorded under.
 * The command line asks no question of a run the site names an agent for.
 */
function agentOf(
  caller: CommandDoorCaller,
  credential: CommandDoorCredentialKind
): string | null {
  if (credential === "agent-key") return AGENT_KEY_AGENT.name;
  if (caller.kind !== "cli" || caller.credential.purpose !== "agent-pass") {
    return null;
  }
  return caller.credential.agentName ?? UNNAMED_AGENT;
}

/**
 * `read`'s answer under `field`, or nothing where it fails: the failure is
 * logged on the site, naming the field, and the answer goes out without it.
 */
async function readOrLeaveOut<T>(
  field: string,
  read: () => Promise<T>,
  reads: CommandDoorSiteReads
): Promise<Partial<Record<string, T>>> {
  try {
    return { [field]: await read() };
  } catch (error) {
    reads.warn(
      `The command door's caller answer left out the site's ${field}: reading it failed.`,
      {
        reason: "command-door-caller-site-read-failed",
        field,
        error: error instanceof Error ? error.message : String(error),
      }
    );
    return {};
  }
}

/**
 * The answer naming who `caller` is, and the site they reach: `{ person:
 * { id, name }, credential, agent, environment, held, schemaVersion }`, the
 * last three each left out where it can't be read.
 *
 * @experimental
 */
export async function callerAnswer(
  caller: CommandDoorCaller,
  deps: Pick<CommandDoorRunDeps, "actorFor"> & CommandDoorSiteStateDeps
): Promise<Response> {
  const reads = deps.siteState;
  const [actor, environment, held, schemaVersion] = await Promise.all([
    deps.actorFor(caller),
    readOrLeaveOut("environment", () => reads.environment(), reads),
    readOrLeaveOut("held", () => reads.held(), reads),
    readOrLeaveOut("schemaVersion", () => reads.schemaVersion(), reads),
  ]);
  const person =
    actor.caller.kind === "person"
      ? { id: actor.caller.person.id, name: actor.caller.person.name }
      : null;
  return respondData({
    person,
    credential: actor.credential,
    agent: agentOf(caller, actor.credential),
    ...environment,
    ...held,
    ...schemaVersion,
  });
}
