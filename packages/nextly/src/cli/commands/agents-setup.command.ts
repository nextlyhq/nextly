/**
 * The declaration of `nextly agents setup`: its options and help, with the action loaded from
 * `./agents-setup` only when it runs.
 *
 * @experimental
 */
import { Option, type Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { FLAG_HELP } from "../render/flags";

/** The `nextly agents` group, made here: `agents setup` is its first command. */
function agentsGroup(program: Command): Command {
  return (
    program.commands.find(command => command.name() === "agents") ??
    program
      .command("agents")
      .description(
        "Set up the coding tools that work on this project (experimental)"
      )
  );
}

/** Register `nextly agents setup` under the `nextly agents` group. */
export function registerAgentsSetupCommand(program: Command): void {
  declareFirstLine(
    withDryRun(
      agentsGroup(program)
        .command("setup")
        .description(
          "Set up the coding tools in use: each one's MCP file, so it starts this project's own `nextly mcp`, and its permission rules where it honours them"
        )
        .option(
          "--tools <list>",
          "Coding tools to set up, comma-separated (claude-code, cursor, codex), or none; without it, the ones found in use"
        )
        .option(
          "--no-rules",
          "Write the MCP files only, not the permission rules"
        )
        .addOption(
          new Option(
            "--refresh",
            "Bring what Nextly set up before up to date, and add nothing else"
          ).conflicts(["tools", "rules"])
        )
        .option(
          "--yes",
          "Apply the plan without asking; needed with no terminal or with --json"
        )
        .option("--json", FLAG_HELP.json, false)
    ).action(
      lazyAction(async () => (await import("./agents-setup")).agentsSetupAction)
    ),
    // It reads the project's files and configuration and may run the package manager; it opens no
    // database.
    startLine("Setting up coding tools...", "no database")
  );
}
