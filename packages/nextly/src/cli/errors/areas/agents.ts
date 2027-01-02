/**
 * Codes for `nextly agents setup`, which writes the coding tools' MCP files and permission rules
 * in the project and adds `@nextlyhq/plugin-mcp` to it: a plan with nobody to approve it, a tool
 * name it doesn't know, a folder that is not a Nextly project, a configuration file outside the
 * project, an install that failed, and a file that could not be written.
 *
 * Each is raised through the builders below, which the error cases call too, so a code's docs
 * example is what the terminal prints.
 *
 * @module cli/errors/areas/agents
 * @experimental
 */

import { placeholderNote } from "../../../shared/lib/shell-word";
import { CliError } from "../cli-error";
import { defineCodes } from "../define";

import { MCP_PACKAGE } from "./mcp";

export const AGENTS_CODES = defineCodes({
  AGENTS_SETUP_NEEDS_APPROVAL: {
    cause:
      "`nextly agents setup` was run with no one at a terminal to approve its plan, or with `--json`, and without `--yes`, so it changed nothing.",
  },
  AGENTS_TOOL_UNKNOWN: {
    cause:
      "`nextly agents setup --tools` named a coding tool Nextly does not set up, so nothing was changed.",
  },
  AGENTS_NOT_A_PROJECT: {
    cause:
      "`nextly agents setup` was run in a folder with no `nextly` installed, so it could not tell which version of `@nextlyhq/plugin-mcp` the project needs, and nothing was changed.",
  },
  AGENTS_CONFIG_OUTSIDE_PROJECT: {
    cause:
      "`nextly agents setup` was given a configuration file outside the project, by `--config` or on Nextly's record, so nothing was changed.",
  },
  AGENTS_INSTALL_FAILED: {
    cause:
      "The package manager could not add `@nextlyhq/plugin-mcp` when `nextly agents setup` ran it, so no coding tool's file was written.",
  },
  AGENTS_FILE_NOT_WRITTEN: {
    cause:
      "`nextly agents setup` could not write one of the coding tools' files, so it stopped there; the files written before it stay.",
  },
});

/** The plan was shown and nobody approved it: no terminal (`reason` "terminal") or `--json`. */
export function agentsSetupNeedsApproval(
  reason: "terminal" | "json",
  command: string
): CliError {
  return new CliError("AGENTS_SETUP_NEEDS_APPROVAL", {
    what: "The plan was not applied: nobody approved it. Nothing was changed.",
    why: `${
      reason === "json"
        ? "With `--json` the command asks nothing."
        : "There is no terminal to ask at, or a coding tool is running the command."
    } Setting up coding tools writes their files and adds a package, so it needs \`--yes\` to go on without a question.`,
    next: `Read the plan, then run \`${command}\` to apply it.${placeholderNote(command)}`,
    context: { reason },
  });
}

/** `--tools` named `names`, which are none of `known`. */
export function agentsToolUnknown(
  names: readonly string[],
  known: readonly string[]
): CliError {
  return new CliError("AGENTS_TOOL_UNKNOWN", {
    what: `Nextly does not set up ${names.map(name => `"${name}"`).join(", ")}. Nothing was changed.`,
    why: `\`--tools\` takes the coding tools Nextly writes files for: ${known.join(", ")}, or none.`,
    next: `Run it again with \`--tools ${known.join(",")}\`, or fewer of them.`,
    context: { names: [...names] },
  });
}

/** `folder` has no `nextly` installed. */
export function agentsNotAProject(folder: string): CliError {
  return new CliError("AGENTS_NOT_A_PROJECT", {
    what: `No \`nextly\` is installed for ${folder}, so the coding tools were not set up. Nothing was changed.`,
    why: `The coding tools start the project's own \`nextly mcp\`, which needs ${MCP_PACKAGE} at exactly the project's version of \`nextly\`.`,
    next: "Run `nextly agents setup` in your Nextly project's folder, or name it with `--cwd`, once its packages are installed.",
    context: { folder },
  });
}

/**
 * The configuration file `file`, from `--config` (`from` "flag") or Nextly's record (`from`
 * "record"), leads outside the project.
 */
export function agentsConfigOutsideProject(
  file: string,
  from: "flag" | "record"
): CliError {
  return new CliError("AGENTS_CONFIG_OUTSIDE_PROJECT", {
    what: `The configuration file ${file} is outside the project, so the coding tools were not set up. Nothing was changed.`,
    why:
      from === "flag"
        ? "Each coding tool starts `nextly mcp` from the project's root and names the configuration file from there, so it must be one of the project's own files, committed with it."
        : "Nextly's record, `.nextly-agents.json`, names it. A record committed with the project never points the coding tools, or this command, at a file outside it.",
    next:
      from === "flag"
        ? "Name a configuration file inside the project with `--config`, or move it into the project."
        : "Run `nextly agents setup --config <your configuration file>`, naming one inside the project, which the record then keeps.",
    context: { file, from },
  });
}

/** The package manager ran `install` and ended with `code`. */
export function agentsInstallFailed(install: string, code: number): CliError {
  return new CliError("AGENTS_INSTALL_FAILED", {
    what: `\`${install}\` ended with exit code ${code}, so ${MCP_PACKAGE} was not added and no coding tool's file was written.`,
    why: "The package manager's own output, above, says why it failed.",
    next: `Fix what the package manager reported, then run \`nextly agents setup\` again.`,
    context: { install, code },
  });
}

/** `file` could not be written; `written` were written before it. */
export function agentsFileNotWritten(
  file: string,
  written: readonly string[],
  cause?: unknown
): CliError {
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? String(cause.code)
      : undefined;
  return new CliError(
    "AGENTS_FILE_NOT_WRITTEN",
    {
      what: `${file} could not be written${code === undefined ? "" : ` (${code})`}, so setup stopped there.${
        written.length > 0
          ? ` Written before it: ${written.join(", ")}.`
          : " No file was written."
      }`,
      why: "Each coding tool's file is written in the project folder; the system refused this one, often for a folder that is not writable.",
      next: `Make ${file} writable, then run \`nextly agents setup\` again: it adds only what is still missing.`,
      context: {
        file,
        written: [...written],
        ...(code === undefined ? {} : { errno: code }),
      },
    },
    cause instanceof Error ? cause : undefined
  );
}
