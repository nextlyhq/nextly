/**
 * The declaration of `nextly mcp`: its option and help, with the action loaded from `./mcp` only
 * when it runs.
 *
 * @experimental
 */
import type { Command } from "commander";

import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { entersSetUpProject } from "../project-entry";
import { SITE_HELP } from "../render/site-flag";
import { declareRunsUntilStopped } from "../usage-data/runs-until-stopped";

/**
 * Register `nextly mcp`, the local MCP server a coding tool starts in a project: it loads
 * `@nextlyhq/plugin-mcp`'s `./stdio` export from the project and serves its tools over standard
 * input and output, as the project's local owner, or with `--site` through a saved site's
 * command door with an agent pass.
 *
 * @experimental
 */
export function registerMcpCommand(program: Command): void {
  declareRunsUntilStopped(
    declareFirstLine(
      // Started in a folder inside a project Nextly set up, it works from the project's root.
      entersSetUpProject(program.command("mcp"))
        .description(
          "Serve Nextly's agent tools to a coding tool over standard input and output, as this project's local owner (experimental)"
        )
        .option("--site <name>", SITE_HELP)
        .action(lazyAction(async () => (await import("./mcp")).mcpAction)),
      // On standard error, as every first line is: standard output carries protocol messages only.
      startLine("Starting the MCP server for coding tools...", "may connect")
    )
  );
}
