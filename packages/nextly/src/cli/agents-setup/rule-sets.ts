/**
 * Which Nextly commands and tools a coding tool's permission rules name, taken from the operation
 * list's risk levels, so a new operation lands in the right set by being declared.
 *
 * - Quiet reads: every command whose operation can't write (its level is `read`, no raise rule
 *   lifts it, and it is no background run: `mayWrite`, the list's own answer) and says that its
 *   answer shows nothing the site holds (`showsSiteData: false`) gets an allow rule, so the coding
 *   tool runs it without asking. A read that shows content, media, people, settings or a run's
 *   result gets none: the tool asks its person first, since what it reads goes to its model's
 *   provider. A tool's rules match by prefix, so a quiet read whose words start any other command
 *   (a read `forms` beside a change `forms delete`, beside a read that shows what the site holds,
 *   or beside an older name of either, an alias the CLI still answers) is left out: its allow rule
 *   would allow the other command too.
 * - Changes on a live site: every command whose operation may write and runs on a saved site's
 *   door gets an ask rule, its aliases too, so the coding tool asks its person first whichever
 *   name the command is typed by. So do the commands a project's own collections and Singles have
 *   (`nextly posts create`), which are typed by words of their own and stand in no operation list.
 * - Risky tools: every tool of the local MCP server, `nextly mcp`, whose operation can reach
 *   `change` or `critical`, raise rules included, gets an ask rule. The tool names are the ones
 *   `nextly mcp` hands the server, from the same list (`operations/tool-names.ts`); which
 *   operations it serves, and how high each can reach, are the rules the server itself reads
 *   (`operations/agent-tools.ts`).
 *
 * Commands still registered by hand carry no risk level, so no rule names them: a coding tool asks
 * before them as it asks before any command no rule allows. None of these rules is what guards the
 * approval page's list; the site holds those runs for the page whatever a coding tool allows.
 *
 * @module cli/agents-setup/rule-sets
 * @experimental
 */
import { highestLevel, servedOnDoor } from "../../operations/agent-tools";
import type { ContentView } from "../../operations/core/content/views";
import type { RiskLevel } from "../../operations/definition";
import { onCommandLine } from "../../operations/doors";
import { levelRank } from "../../operations/levels";
import type { ListedOperation } from "../../operations/list";
import {
  mayWrite,
  showsWhatTheSiteHolds,
} from "../../operations/start-up-checks";
import { toolNameMap } from "../../operations/tool-names";

/** The commands and tools the rules name, each list in the operation list's order. */
export interface RuleSets {
  /**
   * The command words (`plugins list`) of every operation that can't write and shows nothing the site
   * holds.
   */
  readonly reads: readonly string[];
  /**
   * The command words of every operation that may write on a saved site, of each of its aliases, and
   * of each such command of the project's collections and Singles.
   */
  readonly siteChanges: readonly string[];
  /** The local server's tools whose operation can reach `change` or `critical`. */
  readonly riskyTools: readonly string[];
}

/** The lowest level whose tools are risky: what others see changes, or undo can't put it back. */
const RISKY_FROM: RiskLevel = "change";

/** Whether the command `words` begin, word for word, the longer command `other`. */
function startsCommand(words: string, other: string): boolean {
  return other.startsWith(`${words} `);
}

/** Every name the CLI runs `operation`'s command by: its words, then each alias's. */
function typedAs(
  operation: Pick<ListedOperation, "command" | "aliases">
): string[] {
  return [
    operation.command.join(" "),
    ...operation.aliases.map(alias => alias.command.join(" ")),
  ];
}

/** A command of a project's own collection or Single, as far as its rule needs it. */
type ProjectCommand = Pick<
  ContentView,
  "command" | "aliases" | "level" | "raise" | "long" | "doors"
>;

/**
 * The rule sets of `operations`, the whole assembled list; `handCommands` are the words of every
 * command still registered by hand, which a read's allow rule must not reach either, and
 * `projectCommands` those of the project's collections and Singles (`contentViews`).
 */
export function ruleSetsOf(
  operations: readonly ListedOperation[],
  handCommands: readonly string[] = [],
  projectCommands: readonly ProjectCommand[] = []
): RuleSets {
  const names = toolNameMap(operations).names;
  const reads: string[] = [];
  const siteReads: string[] = [];
  const writes: string[] = [];
  const siteChanges: string[] = [];
  const riskyTools: string[] = [];
  operations.forEach((operation, i) => {
    if (
      // The tools `nextly mcp`'s server serves on this machine's door, by the rule it reads.
      servedOnDoor(operation, "local") &&
      levelRank(highestLevel(operation)) >= levelRank(RISKY_FROM)
    ) {
      riskyTools.push(names[i] ?? operation.id);
    }
    if (!onCommandLine(operation)) return;
    if (mayWrite(operation)) {
      writes.push(...typedAs(operation));
      if (operation.doors.includes("site")) {
        siteChanges.push(...typedAs(operation));
      }
    } else if (showsWhatTheSiteHolds(operation)) {
      siteReads.push(...typedAs(operation));
    } else {
      reads.push(operation.command.join(" "));
    }
  });
  // Each shows or changes what the site holds, so none is a quiet read.
  for (const command of projectCommands) {
    const words = typedAs(command);
    if (!mayWrite(command)) siteReads.push(...words);
    else {
      writes.push(...words);
      if (command.doors.includes("site")) siteChanges.push(...words);
    }
  }
  // Every command a read's prefix rule could reach that a coding tool asks before: the list's
  // writers, its reads of what the site holds, and the commands registered by hand, which carry no
  // level.
  const others = [...writes, ...siteReads, ...handCommands];
  return {
    reads: reads.filter(
      words => !others.some(other => startsCommand(words, other))
    ),
    siteChanges,
    riskyTools,
  };
}
