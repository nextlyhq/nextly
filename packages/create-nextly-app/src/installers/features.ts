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

/** Runs a command in the project, the way the installer runs its other steps. */
export type RunCommand = (
  file: string,
  args: readonly string[],
  cwd: string
) => Promise<void>;

const runInProject: RunCommand = async (file, args, cwd) => {
  await execa(file, [...args], { cwd });
};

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
      await run(file, args, cwd);
    } catch (error) {
      const reason =
        (error as { shortMessage?: string }).shortMessage ??
        (error as Error).message;
      throw new FeatureAddError(
        feature,
        featureCommand(feature, packageManager),
        reason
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
