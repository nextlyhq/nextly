/**
 * Codes for `nextly mcp`, the local MCP server a coding tool starts: AI
 * turned off, the `@nextlyhq/plugin-mcp` package missing or at another
 * version than core, an install of it that failed after a person said yes,
 * and a database that is not on this machine.
 *
 * Each is raised through the builders below, which the error cases call too,
 * so a code's docs example is what the terminal prints. `nextly mcp` writes
 * each on one line of standard error (`mcpErrorLine`), since a coding tool
 * shows its server's error stream as a log, and nothing on standard output,
 * which carries only protocol messages.
 *
 * @module cli/errors/areas/mcp
 * @experimental
 */

import { CliError } from "../cli-error";
import { defineCodes } from "../define";

/** The package `nextly mcp` loads. */
export const MCP_PACKAGE = "@nextlyhq/plugin-mcp";

/** Why the server needs the package at core's own version. */
const SAME_VERSION =
  "Every Nextly package versions in lockstep, and the server's tools are built from core's operation list, so `nextly mcp` loads only the package at exactly core's version, from the project, and never fetches one.";

/** The setting that turned AI off, as a site owner writes it. */
export type AISetting = "environment" | "configuration";

/** `setting` as a site owner writes it. */
function settingText(setting: AISetting): string {
  return setting === "environment"
    ? "`NEXTLY_AI=off`"
    : '`ai: "off"` in the Nextly config';
}

export const MCP_CODES = defineCodes({
  MCP_AI_TURNED_OFF: {
    cause:
      '`nextly mcp` was run where AI is turned off, by `NEXTLY_AI=off` or `ai: "off"` in the Nextly config, so no MCP server was started and nothing was loaded.',
  },
  MCP_PACKAGE_MISSING: {
    cause:
      "`nextly mcp` found no `@nextlyhq/plugin-mcp` in the project, so no MCP server was started.",
  },
  MCP_PACKAGE_VERSION: {
    cause:
      "`nextly mcp` found `@nextlyhq/plugin-mcp` in the project at another version than `nextly`, so no MCP server was started.",
  },
  MCP_INSTALL_FAILED: {
    cause:
      "The package manager could not install `@nextlyhq/plugin-mcp` when `nextly mcp` offered it, so no MCP server was started.",
  },
  MCP_LIVE_DATABASE: {
    cause:
      "`nextly mcp` was pointed at a database that is not on this machine, without `--site`, so no MCP server was started and nothing was read.",
  },
});

/** `nextly mcp` was run where `setting` turns AI off. */
export function mcpAITurnedOff(setting: AISetting): CliError {
  return new CliError("MCP_AI_TURNED_OFF", {
    what: `AI is turned off by ${settingText(setting)}, so no MCP server was started.`,
    why: "AI turned off holds every way an agent reaches the site, the local MCP server included, and nothing a command does lifts it.",
    next: `Remove ${settingText(setting)} to turn AI on, then start \`nextly mcp\` again.`,
    context: { setting },
  });
}

/** The project has no `@nextlyhq/plugin-mcp`; `install` is the command that adds core's version. */
export function mcpPackageMissing(install: string): CliError {
  return new CliError("MCP_PACKAGE_MISSING", {
    what: `${MCP_PACKAGE} is not installed in this project, so no MCP server was started.`,
    why: `\`nextly mcp\` serves its tools from ${MCP_PACKAGE}'s \`./stdio\` export, installed in the project. ${SAME_VERSION}`,
    next: `Install it with \`${install}\`, then restart your coding tool.`,
    context: { install },
  });
}

/** The project has `@nextlyhq/plugin-mcp` at `found`, not core's version. */
export function mcpPackageVersion(found: string, install: string): CliError {
  return new CliError("MCP_PACKAGE_VERSION", {
    what: `${MCP_PACKAGE} ${found} is installed in this project, which is not the version of \`nextly\` it runs with, so no MCP server was started.`,
    why: SAME_VERSION,
    next: `Install the matching version with \`${install}\`, then restart your coding tool.`,
    context: { found, install },
  });
}

/** The package manager ran `install` and ended with `code`. */
export function mcpInstallFailed(install: string, code: number): CliError {
  return new CliError("MCP_INSTALL_FAILED", {
    what: `\`${install}\` ended with exit code ${code}, so ${MCP_PACKAGE} was not installed and no MCP server was started.`,
    why: "The package manager's own output, above, says why it failed.",
    next: `Fix what the package manager reported and run \`${install}\` yourself, then restart your coding tool.`,
    context: { install, code },
  });
}

/** `nextly mcp` would work on `database`, which is not on this machine. */
export function mcpLiveDatabase(database: string): CliError {
  return new CliError("MCP_LIVE_DATABASE", {
    what: `\`nextly mcp\` would work on ${database}, which is not on this machine, so no MCP server was started. Nothing was read.`,
    why: "On this machine the server acts as the project's local owner, on a database on this machine; a live site is reached only through its command door, as the person signed in there, with an agent pass.",
    next: "Point DATABASE_URL at a database on this machine, or reach the live site through its command door: save it with `nextly sites add <name> <url>`, sign in with `nextly login <name>`, then start `nextly mcp --site <name>`.",
    context: { database },
  });
}

/**
 * `error` on one line, as `nextly mcp` writes it to standard error: what
 * happened, what to do next, and its code. A coding tool shows its server's
 * error stream as a log, where a line of its own is what a person reads.
 */
export function mcpErrorLine(error: CliError): string {
  return `✗ nextly mcp · ${error.what} ${error.next} (${error.code})`;
}
