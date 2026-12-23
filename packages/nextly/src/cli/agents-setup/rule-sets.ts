/**
 * Which Nextly commands and tools a coding tool's permission rules name, taken from the operation
 * list's risk levels, so a new operation lands in the right set by being declared.
 *
 * - Reads: every command whose operation can't write (its level is `read`, no raise rule lifts
 *   it, and it is no background run: `mayWrite`, the list's own answer) gets an allow rule, so the
 *   coding tool runs it without asking. A tool's rules match by prefix, so a read whose words
 *   start another command (a read `forms` beside a change `forms delete`, or beside a change's
 *   older name, an alias the CLI still answers) is left out: its allow rule would allow the other
 *   command too.
 * - Changes on a live site: every command whose operation may write and runs on a saved site's
 *   door gets an ask rule, its aliases too, so the coding tool asks its person first whichever
 *   name the command is typed by.
 * - Risky tools: every tool of the local MCP server, `nextly mcp`, whose operation can reach
 *   `change` or `critical`, raise rules included, gets an ask rule. The tool names are the ones
 *   `nextly mcp` hands the server, from the same list (`operations/tool-names.ts`).
 *
 * Commands still registered by hand carry no risk level, so no rule names them: a coding tool asks
 * before them as it asks before any command no rule allows. None of these rules is what guards the
 * approval page's list; the site holds those runs for the page whatever a coding tool allows.
 *
 * @module cli/agents-setup/rule-sets
 * @experimental
 */
import type { RiskLevel } from "../../operations/definition";
import { levelRank } from "../../operations/levels";
import type { ListedOperation } from "../../operations/list";
import { mayWrite } from "../../operations/start-up-checks";
import { toolNameMap } from "../../operations/tool-names";

/** The commands and tools the rules name, each list in the operation list's order. */
export interface RuleSets {
  /** The command words (`jobs list`) of every operation that can't write. */
  readonly reads: readonly string[];
  /** The command words of every operation that may write on a saved site, and of each of its aliases. */
  readonly siteChanges: readonly string[];
  /** The local server's tools whose operation can reach `change` or `critical`. */
  readonly riskyTools: readonly string[];
}

/** The lowest level whose tools are risky: what others see changes, or undo can't put it back. */
const RISKY_FROM: RiskLevel = "change";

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

/** The highest level a run of `operation` can reach: its own, or a raise rule's. */
function highestLevel(operation: ListedOperation): RiskLevel {
  return (operation.raise ?? []).reduce<RiskLevel>(
    (highest, raise) =>
      levelRank(raise.level) > levelRank(highest) ? raise.level : highest,
    operation.level
  );
}

/** Whether the command `words` begin, word for word, the longer command `other`. */
function startsCommand(words: string, other: string): boolean {
  return other.startsWith(`${words} `);
}

/**
 * The rule sets of `operations`, the whole assembled list; `handCommands` are the words of every
 * command still registered by hand, which a read's allow rule must not reach either.
 */
export function ruleSetsOf(
  operations: readonly ListedOperation[],
  handCommands: readonly string[] = []
): RuleSets {
  const names = toolNameMap(operations).names;
  const reads: string[] = [];
  const writes: string[] = [];
  const siteChanges: string[] = [];
  const riskyTools: string[] = [];
  operations.forEach((operation, i) => {
    if (
      servedLocally(operation) &&
      levelRank(highestLevel(operation)) >= levelRank(RISKY_FROM)
    ) {
      riskyTools.push(names[i] ?? operation.id);
    }
    if (!hasCommand(operation)) return;
    const words = operation.command.join(" ");
    if (!mayWrite(operation)) {
      reads.push(words);
      return;
    }
    // Every name the CLI runs the command by: its words, then each alias's.
    const typedAs = [
      words,
      ...operation.aliases.map(alias => alias.command.join(" ")),
    ];
    writes.push(...typedAs);
    if (operation.doors.includes("site")) siteChanges.push(...typedAs);
  });
  // Every command a read's prefix rule could reach that may write: the list's writers, and the
  // commands registered by hand, which carry no level.
  const others = [...writes, ...handCommands];
  return {
    reads: reads.filter(
      words => !others.some(other => startsCommand(words, other))
    ),
    siteChanges,
    riskyTools,
  };
}
