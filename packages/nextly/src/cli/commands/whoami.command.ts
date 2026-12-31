/**
 * The declaration of `nextly whoami`: its option and help, with the action loaded from
 * `./whoami` only when it runs.
 *
 * @experimental
 */
import type { Command } from "commander";

import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/**
 * Register `nextly whoami`, which says who the command line acts as on this project's database,
 * and with `--set` chooses who; with `--site`, or `NEXTLY_SITE` in the process environment, who it
 * acts as on that saved site.
 *
 * @experimental
 */
export function registerWhoamiCommand(program: Command): void {
  declareFirstLine(
    program
      .command("whoami")
      .description(
        "Show who the command line acts as on this project's database (experimental)"
      )
      .option(
        "--set <email>",
        "Act as this person on this project and database from now on, kept in your own settings folder"
      )
      .option(
        "--site <name>",
        "Who the command line acts as on this saved site"
      )
      .action(lazyAction(async () => (await import("./whoami")).whoamiAction)),
    // A line of its own first, and the database's once it has entered the project `--cwd` names,
    // so that line names the database it reads.
    startLine("Finding who the command line acts as...", "may connect")
  );
}
