/**
 * Which operations a door serves to agents as tools, and the highest level a run of one can reach:
 * the one rule for each, read by `nextly mcp`'s server (`@nextlyhq/plugin-mcp`) when it builds a
 * door's tools and their hints, and by `nextly agents setup` when it writes the coding tools'
 * rules for the tools that server serves.
 *
 * Core holds them because core owns the operations, their agent mark, their doors and their levels;
 * the server, which speaks MCP, stays the plugin's. Published as `nextly/agent-tools`, an entry of
 * its own that loads only the levels' order, so the server reads the rules without loading the rest
 * of core, and neither reader keeps a copy.
 *
 * @module operations/agent-tools
 * @experimental
 */
import type { RiskLevel } from "./definition";
import { levelRank } from "./levels";

/** What the rule reads of an operation: its agent marks, its doors, and the inputs read as secrets. */
export interface AgentToolCandidate<Door extends string> {
  readonly chatExposed: boolean;
  /** Marked for coding tools alone, and never for the chat door. */
  readonly codingTools?: boolean;
  readonly doors: readonly Door[];
  readonly secretInputs?: readonly unknown[];
}

/**
 * @experimental Whether `door` serves `operation` to agents as a tool: marked for agents, or for
 * coding tools alone where the door isn't the chat apps' one; run on that door; and with no secret
 * input, since a secret given in a chat stays in the chat's history and in whatever the chat app
 * keeps of it.
 */
export function servedOnDoor<Door extends string>(
  operation: AgentToolCandidate<Door>,
  door: Door
): boolean {
  const isMarked =
    operation.chatExposed ||
    (operation.codingTools === true && door !== "chat");
  return (
    isMarked &&
    operation.doors.includes(door) &&
    (operation.secretInputs ?? []).length === 0
  );
}

/** What decides how high a run can reach: the declared level, and the level each raise rule names. */
export interface LeveledOperation {
  readonly level: RiskLevel;
  readonly raise?: readonly { readonly level: RiskLevel }[];
}

/**
 * @experimental The highest level any run of `operation` can reach: its declared level, or a higher
 * one a raise rule names. What is settled before a run (a tool's hints, a coding tool's rules) must
 * hold for every run, so it follows this rather than the declared level alone.
 */
export function highestLevel(operation: LeveledOperation): RiskLevel {
  return (operation.raise ?? []).reduce<RiskLevel>(
    (highest, rule) =>
      levelRank(rule.level) > levelRank(highest) ? rule.level : highest,
    operation.level
  );
}
