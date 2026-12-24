/**
 * An API key an admin marked as an agent's: what kind of caller it is, and
 * how its calls are recorded.
 *
 * A caller is an agent when it holds an agent pass, comes through the AI
 * apps' door, or uses a key marked so. Such a key is still an API key, held
 * to its own grants and refused, as every key is, the acts kept for a
 * person; the mark adds that it is an agent's. Through the command door it
 * is the policy's `agent-key` caller, capped by the AI access level as an
 * agent pass is; on REST every call it makes is recorded as an agent acting
 * for the key. An unmarked key is an ordinary key, as before.
 *
 * Pure: nothing here reads the database, so any door can ask it with the
 * mark authentication read.
 *
 * @module domains/agent-access/caller/agent-key
 * @experimental
 */

import { agentNameOf } from "../../../auth/cli-credentials/purposes";
import type { ActorAttribution } from "../../audit/attribution";

/**
 * The kind of caller an API key is, by its mark: the policy's and the
 * command door's `agent-key` for a key marked as an agent's, `api-key` for
 * any other.
 *
 * @experimental
 */
export function apiKeyCallerKind(forAgent: boolean): "agent-key" | "api-key" {
  return forAgent ? "agent-key" : "api-key";
}

/**
 * The agent an agent's key acts as. A key names no agent, so it reads as an
 * agent pass that gave no name reads: "an agent".
 *
 * @experimental
 */
export const AGENT_KEY_AGENT: { readonly name: string } = Object.freeze({
  name: agentNameOf(null),
});

/**
 * Who stands behind a REST call made with the agent's key `keyId`: an agent,
 * through the REST door with a marked key, using that key, named by its id.
 * The row's actor stays the key, so the activity log reads it as an agent
 * acting for the key and its maker.
 *
 * @experimental
 */
export function agentKeyAttribution(keyId: string): ActorAttribution {
  return {
    door: "rest-key",
    agent: { name: AGENT_KEY_AGENT.name },
    credentialId: keyId,
  };
}
