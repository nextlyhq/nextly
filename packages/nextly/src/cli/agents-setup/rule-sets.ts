/**
 * Which Nextly commands and tools a coding tool's permission rules name, taken from the operation
 * list's risk levels, so a new operation lands in the right set by being declared.
 *
 * - Reads: every command whose operation changes nothing (level `read`) gets an allow rule, so the
 *   coding tool runs it without asking.
 * - Changes on a live site: every command whose operation changes something (a level above `read`)
 *   and runs on a saved site's door gets an ask rule, so the coding tool asks its person first.
 * - Risky tools: every tool of the local MCP server, `nextly mcp`, whose operation changes what
 *   others see or can't be undone (`change` or `critical`) gets an ask rule. The tool names are
 *   the ones `nextly mcp` hands the server, from the same list (`operations/tool-names.ts`).
 *
 * Commands still registered by hand carry no risk level, so no rule names them: a coding tool asks
 * before them as it asks before any command no rule allows. None of these rules is what guards the
 * approval page's list; the site holds those runs for the page whatever a coding tool allows.
 *
 * @module cli/agents-setup/rule-sets
 * @experimental
 */
import type { RiskLevel } from "../../operations/definition";
import type { ListedOperation } from "../../operations/list";
import { toolNameMap } from "../../operations/tool-names";

/** The set a command's rule goes in. */
export type CommandSet = "read" | "site-change" | "none";

/** The commands and tools the rules name, each list in the operation list's order. */
export interface RuleSets {
  /** The command words (`jobs list`) of every operation that changes nothing. */
  readonly reads: readonly string[];
  /** The command words of every operation that changes something on a saved site. */
  readonly siteChanges: readonly string[];
  /** The local server's tools whose operation is at `change` or `critical`. */
  readonly riskyTools: readonly string[];
  /** Every command the list gives, by the set its rule goes in. */
  readonly commands: ReadonlyMap<string, CommandSet>;
  /** Every tool name the list gives. */
  readonly tools: ReadonlySet<string>;
}

/** The levels whose tools are risky: what others see changes, or undo can't put it back. */
const RISKY_LEVELS: ReadonlySet<RiskLevel> = new Set<RiskLevel>([
  "change",
  "critical",
]);

/** Whether the CLI has a command for `operation`: one of its doors is the CLI's. */
function hasCommand(operation: ListedOperation): boolean {
  return operation.doors.some(door => door !== "chat");
}

/** Whether `nextly mcp`'s server can serve `operation`: marked for agents, on this machine's door, with no secret input. */
function servedLocally(operation: ListedOperation): boolean {
  return (
    operation.chatExposed &&
    operation.doors.includes("local") &&
    (operation.secretInputs ?? []).length === 0
  );
}

/** The set `operation`'s command goes in. */
function commandSetOf(operation: ListedOperation): CommandSet {
  if (operation.level === "read") return "read";
  return operation.doors.includes("site") ? "site-change" : "none";
}

/** The rule sets of `operations`, the whole assembled list. */
export function ruleSetsOf(operations: readonly ListedOperation[]): RuleSets {
  const names = toolNameMap(operations).names;
  const commands = new Map<string, CommandSet>();
  const tools = new Set<string>();
  const riskyTools: string[] = [];
  operations.forEach((operation, i) => {
    const tool = names[i] ?? operation.id;
    tools.add(tool);
    if (servedLocally(operation) && RISKY_LEVELS.has(operation.level)) {
      riskyTools.push(tool);
    }
    if (hasCommand(operation)) {
      commands.set(operation.command.join(" "), commandSetOf(operation));
    }
  });
  const wordsIn = (set: CommandSet): string[] =>
    [...commands].filter(([, at]) => at === set).map(([words]) => words);
  return {
    reads: wordsIn("read"),
    siteChanges: wordsIn("site-change"),
    riskyTools,
    commands,
    tools,
  };
}
