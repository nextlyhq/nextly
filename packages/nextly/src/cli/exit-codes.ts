/**
 * What a command's exit status means, as the end of its `--help` says it: the
 * codes every command shares, then the codes that command adds. Each command's
 * own codes live here, by its full name, so its help and this list are one
 * thing.
 *
 * @module cli/exit-codes
 */
import type { Command } from "commander";

import { REPAIR_COLUMNS_EXIT_HELP } from "../domains/schema/repair-columns/exit-code";

import {
  endsWithOperationExitCodes,
  exitCodesBlock,
} from "./render/exit-codes";
import { STARTUP_PROBE_ENV, STARTUP_PROBE_EXIT } from "./startup-probe";

/**
 * The codes every command ends with. The start-up probe's is among them, so a
 * run it stopped is named wherever a code is read, and no command uses that
 * code for anything else.
 */
const SHARED_EXIT_CODES = `0 done or nothing to do · 1 failed or refused · ${STARTUP_PROBE_EXIT} stopped by the start-up probe (${STARTUP_PROBE_ENV} is set) · 130 interrupted`;

/**
 * The codes a command adds to the shared ones, keyed by its name as typed after
 * `nextly` (a subcommand with its parent's name before it, as `media orphans`).
 */
export const COMMAND_EXIT_CODES: Readonly<Record<string, readonly string[]>> = {
  // `migrateExitCode`: an edited applied file is told apart from any other
  // failure.
  migrate: ["2 an applied migration file was edited since it ran"],
  // `REPAIR_COLUMNS_EXIT`: when more than one holds, could not run (1), then
  // failed or interrupted (3), then differences remain (2).
  "repair-columns": REPAIR_COLUMNS_EXIT_HELP,
  // `COMPONENT_MAP_CHECK_EXIT`.
  "generate:types": [
    "with --check: 2 the component map is out of step with the config, 1 it could not be checked",
  ],
};

/** The block that ends a help: the shared codes, then `own`. */
function exitCodesHelp(own: readonly string[]): string {
  return exitCodesBlock(SHARED_EXIT_CODES, own);
}

/**
 * Ends the help of every command under `parent`, at any depth, with its exit codes; a command
 * built from the operation list already ends with its operation's, and takes no second block.
 */
function addCommandsExitCodesHelp(
  parent: Command,
  prefix: readonly string[]
): void {
  for (const command of parent.commands) {
    const path = [...prefix, command.name()];
    if (!endsWithOperationExitCodes(command)) {
      command.addHelpText(
        "after",
        exitCodesHelp(COMMAND_EXIT_CODES[path.join(" ")] ?? [])
      );
    }
    addCommandsExitCodesHelp(command, path);
  }
}

/**
 * Ends the program's help with the shared codes, and every command's, at any
 * depth, with its own. Run once every command is registered, so the block
 * comes after any help text the program or a command adds itself.
 */
export function addExitCodesHelp(program: Command): void {
  program.addHelpText("after", exitCodesHelp([]));
  addCommandsExitCodesHelp(program, []);
}
