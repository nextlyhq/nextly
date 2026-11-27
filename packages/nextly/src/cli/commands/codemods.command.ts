/**
 * The declaration of `nextly codemods run`, with the action loaded from
 * `./codemods/run-codemod` only when it runs.
 *
 * @experimental The command and its codemods' names may change before the
 * command is declared stable.
 */
import type { Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/** Registers `nextly codemods` and its one verb, `run`. */
export function registerCodemodsCommand(program: Command): void {
  const codemods = program
    .command("codemods")
    .description(
      "Rewrite a project's own code for a change in Nextly (experimental)"
    );

  declareFirstLine(
    withDryRun(
      codemods
        .command("run <name> [paths...]")
        .description(
          "Run a codemod over the project's source files, or the files and folders given. checked-server-calls: make server calls that relied on trusted access ask for it"
        )
    )
      .option("--json", "Output as JSON for scripting/CI", false)
      .action(
        lazyAction(
          async () => (await import("./codemods/run-codemod")).runCodemodAction
        )
      ),
    startLine("Running the codemod...", "no database")
  );
}
