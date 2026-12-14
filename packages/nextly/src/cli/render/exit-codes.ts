/**
 * The end of a built command's help: what its exit status means, read from its operation's
 * declaration, so the codes the help names and the codes the operation may end with are one list.
 *
 * The codes every command shares come first, on one line, as the operation contract defines them;
 * then each code the operation adds, in order. A command registered by hand ends its help with
 * the block `cli/exit-codes` writes; a built command carries this one instead, never both.
 *
 * @module cli/render/exit-codes
 * @experimental
 */
import type { Command } from "commander";

import {
  SHARED_EXIT_CODES,
  type OperationDefinition,
} from "../../operations/definition";

/**
 * The shared codes as one help line, in the contract's order (integer keys iterate ascending, so
 * 130 comes last).
 */
const SHARED_LINE = Object.entries(SHARED_EXIT_CODES)
  .map(([code, meaning]) => `${code} ${meaning}`)
  .join(" · ");

/** The commands whose help ends with their operation's exit codes. */
const endedWithOperationCodes = new WeakSet<Command>();

/** The help block: its heading, `shared` on one line, then each of `own` on a line of its own. */
export function exitCodesBlock(shared: string, own: readonly string[]): string {
  return [
    "",
    "Exit codes:",
    `  ${shared}`,
    ...own.map(line => `  ${line}`),
  ].join("\n");
}

/**
 * Ends `command`'s help with the shared codes and every code `operation` adds, lowest first, each
 * with what it means for this operation.
 */
export function addOperationExitCodesHelp(
  command: Command,
  operation: Pick<OperationDefinition, "exitCodes">
): void {
  const own = [...operation.exitCodes]
    .sort((a, b) => a.code - b.code)
    .map(({ code, meaning }) => `${code} ${meaning}`);
  command.addHelpText("after", exitCodesBlock(SHARED_LINE, own));
  endedWithOperationCodes.add(command);
}

/**
 * Whether `command`'s help already ends with its operation's codes, so the block for commands
 * registered by hand is not added after it.
 */
export function endsWithOperationExitCodes(command: Command): boolean {
  return endedWithOperationCodes.has(command);
}
