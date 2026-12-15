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
import type { Feature } from "../plan/values";
import type { PackageManager } from "../types";

import {
  type RunCommand,
  failureReason,
  nextlyCommand,
  projectEnvironment,
  runInProject,
} from "./project-cli";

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
function featureAdd(feature: PluginFeature, packageManager: PackageManager) {
  return nextlyCommand(packageManager, [
    "plugins",
    "add",
    FEATURE_PLUGINS[feature].pkg,
  ]);
}

/** The command that adds `feature`, as a person types it in the project. */
export function featureCommand(
  feature: PluginFeature,
  packageManager: PackageManager
): string {
  return featureAdd(feature, packageManager).shown;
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
    const command = featureAdd(feature, packageManager);
    try {
      // `--yes` because ticking the feature at install is the approval
      // `nextly plugins add` asks for, and the add runs with no terminal to
      // ask at. The command shown to re-run by hand stays without it, so a
      // person who types it reads the plan before it applies.
      await run(command.file, [...command.args, "--yes"], cwd, env);
    } catch (error) {
      throw new FeatureAddError(feature, command.shown, failureReason(error));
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
