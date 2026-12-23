/**
 * The kinds of credential the command door takes, and the door's rules that
 * the approval policy does not hold.
 *
 * Which runs the site's AI access level lets through, and which wait for the
 * approval page, are the one approval policy's to answer
 * (`domains/agent-access/policy`): the door asks it with the credential's
 * kind as the caller.
 *
 * Some acts are kept for a person ({@link personOnlyRefusal}): an operation
 * marked `personOnly` runs only for a person's own sign-in, and is refused to
 * an agent pass and an API key, an agent's or not, at every level.
 *
 * No agent pass is issued while the level in force is Off, set so or held
 * there by the AI lock ({@link agentPassIssuanceRefusal}), and an API key
 * marked as an agent's is refused then ({@link agentKeyAIAccessRefusal}).
 *
 * A run's permission is never asked here: the run path's one access check
 * does that.
 *
 * Pure: nothing here reads the database, the request or the environment, so
 * any door, route or gate can ask it with the values it holds.
 *
 * @module domains/command-door/door-level
 * @experimental
 */

import { operationKeptForPerson } from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import { NextlyError } from "../../errors/nextly-error";
import type { AIAccessLevel } from "../ai/ai-contract";

/**
 * The credentials the command door takes: a person's CLI sign-in, an agent
 * pass made from one, an API key an admin marked as an agent's, and any
 * other API key. Each is the approval policy's caller of the same name, so
 * an agent's key is capped by the AI access level as an agent pass is.
 *
 * @experimental
 */
export const COMMAND_DOOR_CREDENTIALS = [
  "cli-sign-in",
  "agent-pass",
  "agent-key",
  "api-key",
] as const;

/** @experimental One of {@link COMMAND_DOOR_CREDENTIALS}. */
export type CommandDoorCredentialKind =
  (typeof COMMAND_DOOR_CREDENTIALS)[number];

/**
 * Why a run of `run`, an act kept for a person, is refused to a call with a
 * `credential` of this kind, or null when it is not one or the call is a
 * person's own sign-in. The acts kept for a person (approving or requesting
 * changes in a workflow, publishing without review, making preview links,
 * accepting a translation suggestion, marks in a document's history) are
 * refused to every agent, whatever its person may do and at every AI access
 * level, and to every API key, as the REST API refuses a key each of them.
 *
 * Asked by the command door's approval rules before the approval policy,
 * before anything is changed.
 *
 * @experimental
 */
export function personOnlyRefusal(
  credential: CommandDoorCredentialKind,
  run: { readonly command: readonly string[]; readonly personOnly: boolean }
): CliError | null {
  if (!run.personOnly || credential === "cli-sign-in") return null;
  return operationKeptForPerson(run.command);
}

/** The AI access level in force, and the lock holding it at Off, if any. */
type AIAccessInForce = {
  readonly level: AIAccessLevel;
  readonly lockedBy: string | null;
};

/**
 * Whether agents are shut out at the AI access level in force, and by which
 * switch: `{ lockedBy: null }` for the setting at Off, `{ lockedBy }` naming
 * the AI lock (`NEXTLY_AI=off`, or the config's `ai: "off"`) that holds it
 * there, or null above Off. The one answer every refusal of an agent at Off
 * is made from, so an agent pass and an agent's key are shut out alike.
 */
function agentsShutOutBy(
  state: AIAccessInForce
): { readonly lockedBy: string | null } | null {
  // A lock always means Off; shut on either, so a state read wrongly never
  // lets an agent in under the lock.
  if (state.level !== "off" && state.lockedBy === null) return null;
  return { lockedBy: state.lockedBy };
}

/**
 * Why no agent pass may be issued at the AI access level in force, or null
 * when one may: while the level is Off, whether the setting says so or the
 * AI lock holds it there, the refusal naming that switch. Above Off a pass
 * is issued, and the level caps what it may run on each call.
 *
 * @experimental
 */
export function agentPassIssuanceRefusal(
  state: AIAccessInForce
): NextlyError | null {
  const shut = agentsShutOutBy(state);
  if (shut === null) return null;
  return NextlyError.agentPassAIAccessOff({
    lockedBy: shut.lockedBy,
    logContext: { reason: "agent-pass-ai-access-off" },
  });
}

/**
 * Why an API key an admin marked as an agent's is refused at the AI access
 * level in force, or null when it is let through: refused on every call
 * while the level is Off, set so or held there by the AI lock, the refusal
 * naming that switch, as an agent pass is refused. Above Off it is let
 * through, held to its own grants as any key is.
 *
 * @experimental
 */
export function agentKeyAIAccessRefusal(
  state: AIAccessInForce
): NextlyError | null {
  const shut = agentsShutOutBy(state);
  if (shut === null) return null;
  return NextlyError.agentKeyAIAccessOff({
    lockedBy: shut.lockedBy,
    logContext: { reason: "agent-key-ai-access-off" },
  });
}
