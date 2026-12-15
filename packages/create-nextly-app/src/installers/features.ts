/**
 * Adds the features ticked at install to the new project, each through the
 * project's own `nextly plugins add`, so a project made with a feature and one
 * that adds it later get the same packages, configuration and build step.
 *
 * Languages are a feature of the questions but not a plugin: they are stored
 * as the site's languages in its settings, which nothing here writes yet, so
 * {@link languagesLine} tells the person where to add them instead.
 *
 * @module installers/features
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { execa } from "execa";

import type { Feature } from "../plan/values";
import type { PackageManager } from "../types";
import { binaryRunner } from "../utils/package-manager-commands";

/** A feature that is added as a plugin. */
export type PluginFeature = Exclude<Feature, "languages">;

/** The features that are plugins, with the package and the name each is shown by. */
export const FEATURE_PLUGINS: Readonly<
  Record<PluginFeature, { readonly pkg: string; readonly label: string }>
> = {
  "page-builder": {
    pkg: "@nextlyhq/plugin-page-builder",
    label: "Page Builder",
  },
  seo: { pkg: "@nextlyhq/plugin-seo", label: "SEO" },
  forms: { pkg: "@nextlyhq/plugin-form-builder", label: "Forms" },
};

/** The features in `features` that are plugins, in the order given. */
export function pluginFeatures(
  features: readonly Feature[] | undefined
): PluginFeature[] {
  return (features ?? []).filter(
    (feature): feature is PluginFeature => feature in FEATURE_PLUGINS
  );
}

/** The command that adds `feature` to a project installed with `packageManager`. */
export function featureCommand(
  feature: PluginFeature,
  packageManager: PackageManager
): string {
  return `${binaryRunner(packageManager)} nextly plugins add ${FEATURE_PLUGINS[feature].pkg}`;
}

/** How the adding of one feature ended, for the caller to report. */
export interface FeatureAdded {
  feature: PluginFeature;
  label: string;
}

/** A feature the project's `nextly plugins add` refused or failed, and why. */
export class FeatureAddError extends Error {
  constructor(
    readonly feature: PluginFeature,
    readonly command: string,
    readonly reason: string
  ) {
    super(`Adding ${FEATURE_PLUGINS[feature].label} failed: ${reason}`);
    this.name = "FeatureAddError";
  }
}

/** How many of the command's last output lines a failure carries. */
const DIAGNOSTIC_LINES = 20;

/**
 * Why a feature command failed: the exit it ended with, and the end of what
 * it said, error output first. The exit alone ("Command failed with exit
 * code 1") names no cause; the command's own words do. The caller redacts
 * the result before showing it.
 */
function failureReason(error: unknown): string {
  const failed = error as {
    shortMessage?: string;
    message?: string;
    stderr?: unknown;
    stdout?: unknown;
  };
  const exit = failed.shortMessage ?? failed.message ?? String(error);
  const said = [failed.stderr, failed.stdout].find(
    (text): text is string => typeof text === "string" && text.trim() !== ""
  );
  if (said === undefined) return exit;
  const last = said.trimEnd().split(/\r?\n/).slice(-DIAGNOSTIC_LINES);
  return `${exit}\n${last.join("\n")}`;
}

/** Runs a command in the project with exactly `env`, nothing inherited beside it. */
export type RunCommand = (
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) => Promise<void>;

const runInProject: RunCommand = async (file, args, cwd, env) => {
  await execa(file, [...args], { cwd, env, extendEnv: false });
};

/**
 * Every variable Nextly reads a database from: the app URL and its direct
 * pair, for each name a host sets, and the dialect.
 */
const DATABASE_VARIABLES = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "DB_DIALECT",
];

/** The names `.env` in `cwd` sets, or none where it has no `.env`. */
async function envFileNames(cwd: string): Promise<string[]> {
  const text = await readFile(path.join(cwd, ".env"), "utf-8").catch(
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return "";
      throw error;
    }
  );
  return text
    .split(/\r?\n/)
    .map(
      line => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
    )
    .filter((name): name is string => name !== undefined);
}

/**
 * The environment the project's own CLI runs in: this process's, without the
 * database variables and without anything the project's `.env` sets. The CLI
 * lets the process environment win over `.env`, so a `DATABASE_URL` left in
 * the shell would otherwise send the plugin's tables to another database
 * than the one the installer checked and wrote.
 */
export async function projectEnvironment(
  cwd: string,
  inherited: NodeJS.ProcessEnv = process.env
): Promise<NodeJS.ProcessEnv> {
  const owned = new Set([...DATABASE_VARIABLES, ...(await envFileNames(cwd))]);
  return Object.fromEntries(
    Object.entries(inherited).filter(([name]) => !owned.has(name))
  );
}

/**
 * Adds each of `features`, in order, through the project's own CLI. Stops at
 * the first that fails, with a {@link FeatureAddError} naming it, its cause
 * and the command that adds it again; those before it stay added. Calls
 * `onAdded` as each finishes, so the caller can show a line per feature.
 */
export async function addFeatures(
  cwd: string,
  features: readonly PluginFeature[],
  packageManager: PackageManager,
  onAdded: (added: FeatureAdded) => void,
  run: RunCommand = runInProject
): Promise<void> {
  const env = await projectEnvironment(cwd);
  for (const feature of features) {
    const [file, ...prefix] = binaryRunner(packageManager).split(" ");
    const args = [
      ...prefix,
      "nextly",
      "plugins",
      "add",
      FEATURE_PLUGINS[feature].pkg,
    ];
    try {
      await run(file, args, cwd, env);
    } catch (error) {
      throw new FeatureAddError(
        feature,
        featureCommand(feature, packageManager),
        failureReason(error)
      );
    }
    onAdded({ feature, label: FEATURE_PLUGINS[feature].label });
  }
}

/**
 * The line that tells the person where to add the languages they chose, or
 * none when only the main language was chosen. `languages` has the main
 * language first, as a plan holds them.
 */
export function languagesLine(
  languages: readonly string[] | undefined
): string | undefined {
  const added = (languages ?? []).slice(1);
  if (added.length === 0) return undefined;
  return `Languages (${added.join(", ")}): add them under Settings › Languages, http://localhost:3000/admin/settings/languages, once you have created your admin account.`;
}
