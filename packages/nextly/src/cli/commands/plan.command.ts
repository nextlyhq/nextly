/**
 * The declaration of `nextly plan` and its one verb, `run`, with the action loaded from
 * `./plan-run` only when it runs.
 *
 * @experimental The command, its plan file's shape and its output may change in a later release.
 */
import type { Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { FLAG_HELP } from "../render/flags";
import { SITE_HELP } from "../render/site-flag";

/** Registers `nextly plan` and `nextly plan run <file|->`. */
export function registerPlanCommands(program: Command): void {
  const plan = program
    .command("plan")
    .description(
      "Send several commands to a live site as one plan, approved once (experimental)"
    );
  declareFirstLine(
    withDryRun(
      plan
        .command("run")
        .description(
          "Send the commands in a plan file to a saved site in one call: where any needs a person's approval, the whole plan waits for one approval (experimental)"
        )
        .argument(
          "<file>",
          'The plan: a JSON array of { "command": "<words>", "data": { ... } }, or - to read it from standard input'
        )
        .option("--site <name>", SITE_HELP)
    )
      .option("--json", FLAG_HELP.json)
      .option("--no-wait", FLAG_HELP.noWait)
      .option("--yes", FLAG_HELP.yes)
      .action(
        lazyAction(async () => (await import("./plan-run")).planRunAction)
      ),
    startLine("Sending the plan to the site...", "no database")
  );
}
