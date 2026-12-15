/**
 * Printing a command's first line, apart from declaring it (`first-line.ts`).
 *
 * Printing reads the terminal's own environment (`environment.ts`, which
 * loads `@next/env` by path) and the run's target. Declaring a line is pure
 * data, which a site's own catalogue of commands builds too, so only the
 * program, which prints, imports this module, and no app's graph reaches it.
 *
 * @module cli/first-line-print
 */
import type { Command } from "commander";

import { runTargetOf } from "./door-client/target";
import { announceMode, announceStart } from "./environment";
import { declaredFirstLine } from "./first-line";
import { takesSiteFlag } from "./render/site-flag";

/**
 * Prints the first line `command` declared, through the writer the program set
 * for the run (nothing under `--quiet`). The database line is printed once a
 * run, so the command's own connection does not print it again.
 */
export function printFirstLine(command: Command): void {
  const first = declaredFirstLine(command);
  if (first?.kind === "database") {
    // A run on a saved site names no database of this machine: the site's own line follows,
    // once it is known who the run acts as there.
    const target = takesSiteFlag(command) ? runTargetOf(command) : undefined;
    if (target?.kind === "site") {
      announceStart(`Reaching the saved site "${target.name}"...`);
    } else announceMode();
  } else if (first?.kind === "start") announceStart(first.line);
}
