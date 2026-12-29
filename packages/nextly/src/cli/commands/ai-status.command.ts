/**
 * The declaration of `nextly ai status`: options and help, with the action
 * loaded from `./ai-status` only when it runs.
 *
 * @experimental
 */
import type { Command } from "commander";

import { NextlyError } from "../../errors/nextly-error";
import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { FLAG_HELP } from "../render/flags";
import { SITE_HELP } from "../render/site-flag";

/** Register `nextly ai status` under the `nextly ai` group. */
export function registerAIStatusCommand(program: Command): void {
  const ai = program.commands.find(command => command.name() === "ai");
  if (ai === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "cli-ai-group-not-declared" },
    });
  }
  declareFirstLine(
    ai
      .command("status")
      .description(
        "Show whether AI is set up: each provider and where its key comes from, each role's model, the budgets and this month's spend, and the tasks you may run. Sends nothing to a provider"
      )
      .option("--json", FLAG_HELP.json, false)
      .option("--site <name>", SITE_HELP)
      .action(
        lazyAction(async () => (await import("./ai-status")).aiStatusAction)
      ),
    DATABASE_LINE
  );
}
