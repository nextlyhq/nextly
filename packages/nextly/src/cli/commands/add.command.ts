/**
 * The declaration of `nextly add` and `nextly plugins add`, one command under
 * two names: its arguments, options and help, with the action loaded from
 * `./add` only when the command runs.
 */
import type { Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/** What `nextly add` and `nextly plugins add` do, in their help. */
const ADD_DESCRIPTION =
  "Check that a plugin fits and show the plan; once approved, apply it as one step, and put every file back if any step fails";

/** Collects a repeated option into a list, in the order given. */
const collect = (value: string, previous: string[]): string[] => [
  ...previous,
  value,
];

/** Gives `command` the add command's arguments, options and action. */
export function defineAddCommand(command: Command): Command {
  // `--dry-run` carries the one meaning and help line it has everywhere.
  return declareFirstLine(
    withDryRun(command.description(ADD_DESCRIPTION))
      .option(
        "--option <name=value>",
        "A value the plugin asks for at install; repeat for each",
        collect,
        []
      )
      .option("--plan", "Show the plan; change nothing", false)
      .option(
        "--json",
        "Give the plan, and what was applied, as one JSON document; applying needs --yes",
        false
      )
      .option(
        "--yes",
        "Apply the plan without asking; needed with no terminal or with --json",
        false
      )
      // Declared so a run aimed at a site is refused in the command's own
      // words: plugins are added in code, then committed and deployed.
      .option(
        "--site <name>",
        "Refused: plugins are added on your machine, then deployed"
      )
      .option("-D, --dev", "Install as a dev dependency", false)
      .option(
        "--skip-install",
        "Skip the package-manager install: the package is installed already",
        false
      )
      .action(lazyAction(async () => (await import("./add")).addAction)),
    // A run reads the registry and installs a package before it connects,
    // unless it is told to skip that; a plan or a dry run connects to nothing.
    startLine("Reading the plugin to add...", {
      untimed:
        "reads the package registry and installs a package before it connects, unless told to skip it, and a plan or a dry run does neither",
    })
  );
}

/** Register the `add` command with the program. */
export function registerAddCommand(program: Command): void {
  defineAddCommand(program.command("add <package>"));
}
