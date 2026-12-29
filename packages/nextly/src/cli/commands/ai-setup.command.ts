/**
 * The declaration of `nextly ai setup`: options and help, with the action
 * loaded from `./ai-setup` only when it runs.
 *
 * @experimental
 */
import { Option, type Command } from "commander";

import { NextlyError } from "../../errors/nextly-error";
import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { FLAG_HELP } from "../render/flags";
import { SITE_HELP } from "../render/site-flag";

/** Collects a repeated option into a list, in the order given. */
const collect = (value: string, previous: string[]): string[] => [
  ...previous,
  value,
];

/** The `nextly ai` group, which `registerAICommand` declares. */
function aiGroup(program: Command): Command {
  const ai = program.commands.find(command => command.name() === "ai");
  if (ai === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "cli-ai-group-not-declared" },
    });
  }
  return ai;
}

/** Register `nextly ai setup` under the `nextly ai` group. */
export function registerAISetupCommand(program: Command): void {
  const ai = aiGroup(program).description(
    "Set up and check the site's AI (experimental)"
  );
  declareFirstLine(
    withDryRun(
      ai
        .command("setup")
        .description(
          "Add AI to this project: the AI package (with its plan), the provider's key, a model for each role, a monthly site budget, then Test my key"
        )
        .option(
          "--provider <kind>",
          "The AI provider: openai, anthropic, google, mistral or gateway"
        )
        .option(
          "--role <role=model>",
          "A role's model (fast, writer, vision, embedding, image); repeat for each",
          collect,
          []
        )
        .option(
          "--budget <usd>",
          "A monthly site budget, in US dollars of estimated cost"
        )
        .option("--no-budget", "Set no site budget, and don't ask")
        .option(
          "--key-stdin",
          "Read the provider's key from standard input (a key is never a flag)"
        )
        .option("--no-test", "Skip Test my key at the end")
        .option(
          "--yes",
          "Apply the add's plan and take the proposed models without asking; never supplies a key or a budget"
        )
        .option("--json", FLAG_HELP.json, false)
        .option("--site <name>", SITE_HELP)
        // Declared only to be refused, naming the flag and never its value:
        // undeclared, the parser would echo `--key=<value>` in its refusal.
        .addOption(new Option("--key <key>").hideHelp())
        .addOption(new Option("--api-key <key>").hideHelp())
    ).action(
      lazyAction(async () => (await import("./ai-setup")).aiSetupAction)
    ),
    // Where the project has no AI package, it runs `nextly plugins add`,
    // which reads the package registry and installs, before it connects.
    startLine("Setting up AI...", {
      untimed:
        "runs `nextly plugins add` in a process of its own before it connects, where the project has no AI package, and that reads the package registry and installs a package",
    })
  );
}
