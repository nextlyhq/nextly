/**
 * The refusals and failures of `nextly plugins update`, beside the add's in
 * `plugins.ts`: a plugin not added, a name and `--all` together or neither,
 * an approval nobody gave, access the approved record does not hold, and a
 * step that failed and was put back.
 *
 * @module cli/errors/areas/plugins-update
 */
import { placeholderNote } from "../../../shared/lib/shell-word";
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
  PLUGIN_UPDATE_LABS_STILL_REQUIRED: {
    cause:
      "`nextly plugins update` found that another plugin of the site requires the Labs package a graduation takes out, so it changed nothing.",
  },
  PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS: {
    cause:
      "`nextly plugins update` found that a `next.config` file imports the Labs package a graduation takes out, so it changed nothing.",
  },
  PLUGIN_UPDATE_OPTION_NOT_SET: {
    cause:
      "`nextly plugins update` found that the newer version needs an option the plugin's entry in the configuration does not set, so it changed nothing.",
  },
  PLUGIN_UPDATE_FAILED: {
    cause:
      "A step of `nextly plugins update` failed after the plan was approved, so every project file it changed was put back and the packages were installed again from the restored lockfile, or the error says why not.",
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
    next: `Read the plan, then run \`${command}\` to apply it.${placeholderNote(command)}`,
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

/**
 * The newer version needs options the plugin's entry in the configuration
 * does not set in any form. An update never adds to that entry, so the
 * person adds them.
 */
export function pluginUpdateOptionNotSet(args: {
  name: string;
  version: string;
  file: string;
  local: string;
  options: readonly string[];
}): CliError {
  const list = args.options.join(", ");
  return new CliError("PLUGIN_UPDATE_OPTION_NOT_SET", {
    what: `${args.name} ${args.version} needs ${list}, which the ${args.local}(...) entry in ${args.file} does not set.`,
    why: "An update keeps the plugin's entry in your configuration as you wrote it and never adds to it, and the newer version can't run without it. Nothing was changed.",
    next: `Add ${args.options.map(option => `\`${option}\``).join(", ")} to the ${args.local}(...) entry in ${args.file}, then run \`nextly plugins update ${args.name}\` again.`,
  });
}

/**
 * A graduation would take out a Labs package another plugin of the site
 * requires: that plugin's start would refuse without it, so the person
 * changes or removes it first.
 */
export function pluginUpdateLabsStillRequired(args: {
  from: string;
  to: string;
  /** Each plugin that requires it, with the range it requires. */
  by: readonly string[];
}): CliError {
  return new CliError("PLUGIN_UPDATE_LABS_STILL_REQUIRED", {
    what: `${args.from} can't move to ${args.to} yet: ${args.by.join(", ")} requires ${args.from}.`,
    why: `The update takes ${args.from} out, and a plugin that requires it would stop your site from starting. Nothing was changed.`,
    next: `Update or remove ${args.by.length === 1 ? "that plugin" : "those plugins"} so nothing requires ${args.from}, then run \`nextly plugins update ${args.from}\` again.`,
  });
}

/**
 * A graduation would take out a Labs package a `next.config` file still
 * loads: the update moves only the import in `nextly.config.ts`, so the
 * person changes the Next.js config first.
 */
export function pluginUpdateNextConfigImportsLabs(args: {
  file: string;
  from: string;
  to: string;
  /** What the check could not read, where it can't tell whether the file loads the Labs package. */
  doubt?: string;
}): CliError {
  return new CliError("PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS", {
    what:
      args.doubt === undefined
        ? `${args.from} can't move to ${args.to} yet: ${args.file} imports from ${args.from}.`
        : `${args.from} can't move to ${args.to} yet: whether ${args.file} imports from ${args.from} can't be told, as it loads ${args.doubt}, which can't be read.`,
    why: `The update takes ${args.from} out and moves only the plugin's import in nextly.config.ts, so the Next.js build would no longer find what ${args.file} imports. Nothing was changed.`,
    next: `Change ${args.file} to import from ${args.to} instead of ${args.from}, then run \`nextly plugins update ${args.from}\` again.`,
  });
}

/**
 * A step of the update failed: the files were put back, and the step and its
 * reason named. `packages` says whether node_modules went back to the
 * restored lockfile: where its install could not run, the newer version may
 * still be installed, and the person runs the install.
 */
export function pluginUpdateFailed(args: {
  name: string;
  from: string;
  step: string;
  reason: string;
  restored: readonly string[];
  packages: "reinstalled" | "not-needed" | "not-reinstalled";
}): CliError {
  const put =
    args.restored.length === 0
      ? "No project file had changed."
      : `Put back as they were: ${args.restored.join(", ")}.`;
  const back = args.packages !== "not-reinstalled";
  return new CliError("PLUGIN_UPDATE_FAILED", {
    what: back
      ? `Updating ${args.name} failed at its ${args.step} step; the site keeps ${args.from}.`
      : `Updating ${args.name} failed at its ${args.step} step, and node_modules could not be put back at ${args.from}.`,
    why: `${closed(args.reason)} ${put}${
      args.packages === "reinstalled"
        ? " node_modules was installed again from the restored lockfile."
        : ""
    }`,
    next: back
      ? "Fix what the reason names, then run the command again."
      : "Run your package manager's install, so node_modules matches the restored lockfile, then fix what the reason names and run the command again.",
  });
}
