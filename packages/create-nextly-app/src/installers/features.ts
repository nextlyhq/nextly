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
import path from "node:path";

import fs from "fs-extra";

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

/**
 * The files of a new project's Blank start a feature takes the place of, and
 * the file its add writes in their place, as paths from the project. The Page
 * Builder adds a pages route that serves `/`, and the Blank start's welcome
 * page serves `/` too: two routes for one address stop the build, and while
 * the welcome page is there `nextly plugins add` names it as a conflict and
 * copies no route. Until a page is set as the homepage, the route shows a
 * welcome of its own at `/`.
 */
const START_FILES_REPLACED: Partial<
  Record<
    PluginFeature,
    { readonly files: readonly string[]; readonly by: string }
  >
> = {
  "page-builder": {
    files: ["src/app/(frontend)/page.tsx"],
    by: "src/app/(frontend)/[[...slug]]/page.tsx",
  },
};

/** A project-relative path, written with `/`, in the project. */
const inProject = (cwd: string, file: string) =>
  path.join(cwd, ...file.split("/"));

/**
 * Takes the start's files a feature replaces out of a new project before its
 * add, keeping their bytes, and returns what puts them back. Nothing to take
 * in an app that was there already, whose files are its own.
 */
async function setAsideStartFiles(
  cwd: string,
  feature: PluginFeature,
  newProject: boolean
): Promise<{ restore: () => Promise<void>; by: string | undefined }> {
  const replaced = newProject ? START_FILES_REPLACED[feature] : undefined;
  const kept: { file: string; bytes: Buffer }[] = [];
  for (const file of replaced?.files ?? []) {
    const at = inProject(cwd, file);
    if (!(await fs.pathExists(at))) continue;
    kept.push({ file: at, bytes: await fs.readFile(at) });
    await fs.remove(at);
  }
  return {
    by: replaced?.by,
    restore: async () => {
      for (const { file, bytes } of kept) await fs.outputFile(file, bytes);
    },
  };
}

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

/** How {@link addFeatures} runs. */
export interface AddFeaturesOptions {
  /**
   * Whether the project was made from a start by this run, so the start's
   * files a feature takes the place of are this run's own, and make way for
   * the feature's. An app that was there already keeps its own:
   * `nextly plugins add` names any that conflict, and never deletes one.
   */
  newProject: boolean;
  /** How a command runs in the project; the tests stand one in. */
  run?: RunCommand;
}

/**
 * Adds each of `features`, in order, through the project's own CLI. Stops at
 * the first that fails, with a {@link FeatureAddError} naming it, its cause
 * and the command that adds it again; those before it stay added. Calls
 * `onAdded` as each finishes, so the caller can show a line per feature.
 *
 * In a new project, the start's files a feature takes the place of are set
 * aside before its add, which would otherwise name them as conflicts and add
 * nothing in their place, and put back unless the add succeeds and wrote its
 * own: a failed add leaves the project whole, with its welcome page.
 */
export async function addFeatures(
  cwd: string,
  features: readonly PluginFeature[],
  packageManager: PackageManager,
  onAdded: (added: FeatureAdded) => void,
  { newProject, run = runInProject }: AddFeaturesOptions
): Promise<void> {
  const env = await projectEnvironment(cwd);
  for (const feature of features) {
    const command = featureAdd(feature, packageManager);
    const aside = await setAsideStartFiles(cwd, feature, newProject);
    try {
      // `--yes` because ticking the feature at install is the approval
      // `nextly plugins add` asks for, and the add runs with no terminal to
      // ask at. The command shown to re-run by hand stays without it, so a
      // person who types it reads the plan before it applies.
      await run(command.file, [...command.args, "--yes"], cwd, env);
    } catch (error) {
      await aside.restore();
      throw new FeatureAddError(feature, command.shown, failureReason(error));
    }
    // An add that wrote nothing in their place leaves the project its own.
    if (
      aside.by !== undefined &&
      !(await fs.pathExists(inProject(cwd, aside.by)))
    ) {
      await aside.restore();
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
