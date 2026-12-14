/**
 * The declaration of `nextly build`: its options and help, with the action
 * loaded from `./build` only when the command runs.
 */
import type { Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/**
 * Register the build command with the program
 *
 * @param program - Commander program instance
 */
export function registerBuildCommand(program: Command): void {
  // `--dry-run` carries the one meaning and help line it has everywhere.
  declareFirstLine(
    withDryRun(
      program
        .command("build")
        .description(
          "Production build - validate collections and generate files"
        )
    )
      .option("--strict", "Fail on any validation warnings", false)
      .option(
        "--skip-migrations-check",
        "Skip migration status verification",
        false
      )
      .option("--no-types", "Skip TypeScript type generation")
      // Positive first, so an option neither form names stays undefined and
      // the config's `typescript.declare` and `typescript.zod` decide, as in
      // `generate:types`.
      .option(
        "--declare",
        "Write the module declaration (default: typescript.declare, on unless set false)"
      )
      .option("--no-declare", "Skip module declaration/augmentation")
      .option(
        "--zod",
        "Write a Zod schema per collection (default: typescript.zod, off unless set true)"
      )
      .option("--no-zod", "Skip Zod validation schema generation")
      .action(lazyAction(async () => (await import("./build")).buildAction)),
    // The build names its database only when it checks the migrations, which
    // `--skip-migrations-check` leaves out.
    startLine("Building...", "may connect")
  );
}
