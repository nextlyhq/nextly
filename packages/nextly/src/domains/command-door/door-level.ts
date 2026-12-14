/**
 * Which runs the site's AI access level lets through the command door, for
 * each kind of credential a call can come with.
 *
 * The level limits agents only. An agent pass acts for its person, within
 * that person's permissions, and only up to the level: Read only lets it
 * read, Drafts lets it save drafts as well, and Full lets it make changes
 * others see. A person's own CLI sign-in and an ordinary API key are held to
 * their own permissions or grants, as everywhere else on the site, and are
 * not capped by the level.
 *
 * A `critical` run goes ahead only once a person approves it, and the door
 * has no approval page yet, so it is refused for every caller, naming that
 * approvals are not available there.
 *
 * Some acts are kept for a person ({@link personOnlyRefusal}): an operation
 * marked `personOnly` runs only for a person's own sign-in, and is refused to
 * an agent pass and an API key at every level.
 *
 * No agent pass is issued while the level in force is Off, set so or held
 * there by the AI lock ({@link agentPassIssuanceRefusal}).
 *
 * The level asked about is the run's own (`levelForRun`): the declared one,
 * raised by the rules its input and target meet. A run's permission is never
 * asked here: the run path's one access check does that.
 *
 * Pure: nothing here reads the database, the request or the environment, so
 * any door, route or gate can ask it with the values it holds.
 *
 * @module domains/command-door/door-level
 * @experimental
 */

import {
  approvalsNotAvailable,
  operationKeptForPerson,
} from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import { NextlyError } from "../../errors/nextly-error";
import type { RiskLevel } from "../../operations/definition";
import { levelRank } from "../../operations/levels";
import { AI_ACCESS_LEVEL_LABELS, type AIAccessLevel } from "../ai/ai-contract";

/**
 * The credentials the command door takes: a person's CLI sign-in, an agent
 * pass made from one, and an API key.
 *
 * @experimental
 */
export const COMMAND_DOOR_CREDENTIALS = [
  "cli-sign-in",
  "agent-pass",
  "api-key",
] as const;

/** @experimental One of {@link COMMAND_DOOR_CREDENTIALS}. */
export type CommandDoorCredentialKind =
  (typeof COMMAND_DOOR_CREDENTIALS)[number];

/**
 * The highest level each AI access level lets an agent run, or null for Off,
 * which lets it run nothing.
 */
const AGENT_LEVEL_CAP: Readonly<Record<AIAccessLevel, RiskLevel | null>> =
  Object.freeze({
    off: null,
    "read-only": "read",
    drafts: "draft",
    full: "change",
  });

/** What an agent may run at each AI access level, as a refusal says it. */
const AGENT_MAY_RUN: Readonly<Record<AIAccessLevel, string>> = Object.freeze({
  off: "nothing",
  "read-only": "reads",
  drafts: "reads and drafts",
  full: "reads, drafts and changes",
});

/** A run as the rule reads it: its command words and its level. */
export interface DoorRun {
  readonly command: readonly string[];
  /** The run's own level: the declared one, raised by its input and target. */
  readonly level: RiskLevel;
}

/**
 * Why a run of `run` through the command door, by a call with a `credential`
 * of this kind, is refused at the site's AI access `setting`, or null when
 * the level lets it go ahead (its permission is still the run path's to
 * check):
 *
 * - a `critical` run, for every caller: approvals are not available there;
 * - an agent pass's run above what `setting` lets agents run.
 *
 * @experimental
 */
export function doorLevelRefusal(
  credential: CommandDoorCredentialKind,
  setting: AIAccessLevel,
  run: DoorRun
): NextlyError | null {
  if (run.level === "critical") {
    return approvalsNotAvailable(run.command, run.level, "site");
  }
  if (credential !== "agent-pass") return null;
  const cap = AGENT_LEVEL_CAP[setting];
  if (cap !== null && levelRank(run.level) <= levelRank(cap)) return null;
  return NextlyError.aiAccessLevelExceeded({
    setting: AI_ACCESS_LEVEL_LABELS[setting],
    agentsMayRun: AGENT_MAY_RUN[setting],
    command: `nextly ${run.command.join(" ")}`,
    level: run.level,
  });
}

/**
 * Why a run of `run`, an act kept for a person, is refused to a call with a
 * `credential` of this kind, or null when it is not one or the call is a
 * person's own sign-in. The acts kept for a person (approving or requesting
 * changes in a workflow, publishing without review, making preview links,
 * accepting a translation suggestion, marks in a document's history) are
 * refused to every agent, whatever its person may do and at every AI access
 * level, and to an API key, as the REST API refuses a key each of them.
 *
 * Asked by the command door's approval rules beside
 * {@link doorLevelRefusal}, before anything is changed.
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

/**
 * Why no agent pass may be issued at the AI access level in force, or null
 * when one may: while the level is Off, whether the setting says so or the
 * AI lock (`NEXTLY_AI=off`, or the config's `ai: "off"`) holds it there, the
 * refusal naming that switch. Above Off a pass is issued, and the level caps
 * what it may run on each call.
 *
 * @experimental
 */
export function agentPassIssuanceRefusal(state: {
  readonly level: AIAccessLevel;
  readonly lockedBy: string | null;
}): NextlyError | null {
  // A lock always means Off; refused on either, so a state read wrongly
  // never issues a pass under the lock.
  if (state.level !== "off" && state.lockedBy === null) return null;
  return NextlyError.agentPassAIAccessOff({
    lockedBy: state.lockedBy,
    logContext: { reason: "agent-pass-ai-access-off" },
  });
}
