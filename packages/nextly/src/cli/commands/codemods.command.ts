/**
 * The declaration of `nextly codemods run`, with the action loaded from
 * `./codemods/run-codemod` only when it runs.
 *
 * @experimental The command and its codemods' names may change before the
 * command is declared stable.
 */
import { Argument, type Command } from "commander";

import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/** The codemods `nextly codemods run` knows, by name; Commander refuses any other. */
const CODEMOD_NAMES = ["checked-server-calls"] as const;

export type CodemodName = (typeof CODEMOD_NAMES)[number];

/** Registers `nextly codemods` and its one verb, `run`. */
export function registerCodemodsCommand(program: Command): void {
  const codemods = program
    .command("codemods")
    .description(
      "Report the code a change in Nextly affects, for a person to decide (experimental)"
    );

  // It reads and reports only, and changes no file, so it takes no
  // `--dry-run`: a run already is one.
  declareFirstLine(
    codemods
      .command("run")
      .addArgument(
        new Argument("<name>", "the codemod to run").choices(CODEMOD_NAMES)
      )
      .addArgument(
        new Argument(
          "[paths...]",
          "files or folders to read; the whole project by default"
        )
      )
      .description(
        "Report the calls in the project's source files, or the files and folders given, that a change in Nextly affects, each with what to do; changes no file. checked-server-calls: server calls that may have relied on trusted access"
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
