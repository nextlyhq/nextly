/**
 * The refusals and failures of `nextly plugins update`, beside the add's in
 * `plugins.ts`: a plugin not added, a name and `--all` together or neither,
 * an approval nobody gave, access the approved record does not hold, and a
 * step that failed and was put back.
 *
 * @module cli/errors/areas/plugins-update
 */
import { CliError } from "../cli-error";
import { defineCodes } from "../define";

import { closed } from "./plugins";

export const PLUGIN_UPDATE_CODES = defineCodes({
  PLUGIN_NOT_ADDED: {
    cause:
      "`nextly plugins update` named a plugin this project has not added: its package is not in package.json and node_modules.",
  },
  PLUGIN_UPDATE_TARGET_UNCLEAR: {
    cause:
      "`nextly plugins update` was given both a plugin name and `--all`, or neither.",
  },
  PLUGIN_UPDATE_NEEDS_APPROVAL: {
    cause:
      "`nextly plugins update` was run with no one at a terminal to approve the plan, or with `--json`, and without `--yes`, so it changed nothing.",
  },
  PLUGIN_UPDATE_NEW_ACCESS: {
    cause:
      "`nextly plugins update` found that the newer version asks for access the approved record does not hold, and no one at a terminal approved it, so it changed nothing.",
  },
  PLUGIN_UPDATE_FAILED: {
    cause:
      "A step of `nextly plugins update` failed after the plan was approved, so every project file it changed was put back and the packages were installed again from the restored lockfile, back at the version the site had.",
  },
});

/** `nextly plugins update` named a plugin the project has not added. */
export function pluginNotAdded(name: string): CliError {
  return new CliError("PLUGIN_NOT_ADDED", {
    what: `${name} is not added to this project, so there is nothing to update.`,
    why: "Its package is not in the project's package.json and node_modules. Nothing was changed.",
    next: `Run \`nextly plugins add ${name}\` to add it, or \`nextly plugins list\` to see the plugins this project has.`,
  });
}

/** `nextly plugins update` given a name with `--all`, or neither. */
export function updateTargetUnclear(name: string | undefined): CliError {
  return new CliError("PLUGIN_UPDATE_TARGET_UNCLEAR", {
    what:
      name === undefined
        ? "`nextly plugins update` was not told which plugin to update."
        : `\`nextly plugins update\` was given both "${name}" and \`--all\`.`,
    why: "It updates one named plugin, or every plugin the project has added with `--all`, never both. Nothing was changed.",
    next: 'Name one plugin to update, or pass --all to update every plugin: "nextly plugins update <name>" or "nextly plugins update --all".',
  });
}

/**
 * The update's plan needs an approval nobody gave: no terminal to ask at, or
 * `--json`, and no `--yes`. `command` is the one that applies it.
 */
export function pluginUpdateNeedsApproval(
  name: string,
  command: string,
  reason: "no-terminal" | "json"
): CliError {
  return new CliError("PLUGIN_UPDATE_NEEDS_APPROVAL", {
    what: `The plan to update ${name} was not applied: nobody approved it.`,
    why: `${
      reason === "json"
        ? "With `--json` the command asks nothing."
        : "There is no terminal to ask at."
    } Updating a plugin installs new code and changes the project, so it needs \`--yes\` to go on without a question. Nothing was changed.`,
    next: `Read the plan, then run \`${command}\` to apply it.`,
  });
}

/**
 * The newer version asks for access the approved record does not hold, and
 * nobody at a terminal approved it: `--yes` does not, since access is never a
 * routine question.
 */
export function pluginUpdateNewAccess(
  name: string,
  version: string,
  access: readonly string[],
  reason: "no-terminal" | "json"
): CliError {
  return new CliError("PLUGIN_UPDATE_NEW_ACCESS", {
    what: `${name} ${version} asks for access that was not approved before: it ${access.join("; ")}.`,
    why: `${
      reason === "json"
        ? "With `--json` the command asks nothing."
        : "There is no terminal to ask at."
    } An update never widens what a plugin may do without the person approving it again, and \`--yes\` does not approve access. Nothing was changed.`,
    next: `Run \`nextly plugins update ${name}\` at a terminal and answer the question, or stay on the version you have.`,
  });
}

/** A step of the update failed: the files were put back, and the step and its reason named. */
export function pluginUpdateFailed(args: {
  name: string;
  from: string;
  step: string;
  reason: string;
  restored: readonly string[];
  reinstalled: boolean;
}): CliError {
  const put =
    args.restored.length === 0
      ? "No project file had changed."
      : `Put back as they were: ${args.restored.join(", ")}.`;
  return new CliError("PLUGIN_UPDATE_FAILED", {
    what: `Updating ${args.name} failed at its ${args.step} step; the site keeps ${args.from}.`,
    why: `${closed(args.reason)} ${put}${
      args.reinstalled
        ? " node_modules was installed again from the restored lockfile."
        : ""
    }`,
    next: "Fix what the reason names, then run the command again.",
  });
}
