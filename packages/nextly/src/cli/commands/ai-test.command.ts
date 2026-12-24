/**
 * The declaration of `nextly ai` and its `test` command: options and help,
 * with the action loaded from `./ai-test` only when it runs.
 *
 * @experimental
 */
import type { Command } from "commander";

import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { FLAG_HELP } from "../render/flags";

/** Register the `nextly ai` command group. */
export function registerAICommand(program: Command): void {
  const ai = program
    .command("ai")
    .description("Check the site's AI setup (experimental)");

  declareFirstLine(
    ai
      .command("test")
      .description(
        "Test each AI provider's key and each role's model, and say in plain words what to fix"
      )
      .option("--json", FLAG_HELP.json, false)
      .action(lazyAction(async () => (await import("./ai-test")).aiTestAction)),
    DATABASE_LINE
  );
}
