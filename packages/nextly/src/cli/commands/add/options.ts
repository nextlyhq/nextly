/**
 * The command's options, the config file they point at, and the options
 * written back out as the command line that applies a plan.
 */

import { resolve } from "node:path";

import { shellWord } from "../../../shared/lib/shell-word";
import { findNextlyConfig } from "../../utils/config-loader";

export interface AddCommandOptions {
  /** Install as a dev dependency. @default false */
  dev?: boolean;
  /** Skip the package-manager install: the package is installed already. @default false */
  skipInstall?: boolean;
  /** Show the plan and change nothing, as `--plan` does. @default false */
  dryRun?: boolean;
  /** Show the plan and change nothing. @default false */
  plan?: boolean;
  /** Give the plan as one JSON document; needs `--plan` or `--dry-run`. @default false */
  json?: boolean;
  /** A saved site the command was aimed at, which it refuses. */
  site?: string;
  /** The options the plugin asks for, each as `<name>=<value>`. */
  option?: string[];
  /** Apply the plan without asking; needed with no terminal or with `--json`. @default false */
  yes?: boolean;
}

export interface ResolvedAddOptions extends AddCommandOptions {
  cwd?: string;
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
}

/** The config file to register the plugin in: the one `--config` names, or the one the project has. */
export function configFileOf(cwd: string, options: ResolvedAddOptions) {
  return options.config === undefined
    ? findNextlyConfig(cwd)
    : resolve(cwd, options.config);
}

/** `--option name=value` as typed again, its name kept where its value can't be printed. */
export function optionWords(option: string): string {
  const name = /^[\w-]+=/.exec(option)?.[0] ?? "";
  const word = shellWord(option);
  return `--option ${word === "<value>" ? `${name}${word}` : word}`;
}

/**
 * The flags a command that applies a plan repeats from the run that made it:
 * the project and config the plan was read from, so it applies to the same
 * ones from the same shell, and the options the plugin was given.
 */
export function repeatedFlags(options: ResolvedAddOptions): string[] {
  const cwd =
    options.cwd !== undefined && resolve(options.cwd) !== process.cwd()
      ? [`--cwd ${shellWord(options.cwd, "folder")}`]
      : [];
  const config =
    options.config === undefined
      ? []
      : [`--config ${shellWord(options.config, "file")}`];
  return [...cwd, ...config, ...(options.option ?? []).map(optionWords)];
}

/** The command that applies the plan without a question, as the person ran it plus `--yes`. */
export function applyCommand(
  given: string,
  options: ResolvedAddOptions
): string {
  return [
    "nextly plugins add",
    shellWord(given, "plugin"),
    ...repeatedFlags(options),
    ...(options.dev ? ["-D"] : []),
    ...(options.skipInstall ? ["--skip-install"] : []),
    ...(options.json ? ["--json"] : []),
    "--yes",
  ].join(" ");
}
