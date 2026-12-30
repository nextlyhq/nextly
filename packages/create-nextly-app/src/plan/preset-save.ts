/**
 * Saving a preset from the review screen: every answer of the plan but the
 * project name, in the person's Nextly settings folder, in the format
 * `--preset` reads (`./preset`). The project name and the connection string
 * sit beside the plan and never in it, so neither can reach a preset.
 *
 * @experimental
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { nextlySettingsFolder } from "@nextlyhq/telemetry/settings-folder";

import { replaceFile } from "../utils/replace-file";

import { PRESET_VERSION } from "./preset";
import { answerApplies } from "./resolve";
import { PLAN_ANSWER_ORDER, type PlanAnswers, type SetupPlan } from "./values";

/** Answers the machine decides unless the person chose them. */
export type DetectedAnswer = "packageManager" | "git";

/**
 * The answers a preset keeps from a plan: each one the plan asks for, in the
 * questions' order. A Plugin's development database and the languages of a
 * site without "More than one language" are filled in by the plan, not
 * chosen, so they are left out. So are the package manager and git, which
 * this machine decided, unless the person chose them (`chosen`): a preset
 * made inside a repository must not turn git off on a teammate's new folder.
 *
 * @experimental
 */
export function presetAnswersOf(
  plan: SetupPlan,
  chosen: readonly DetectedAnswer[] = []
): PlanAnswers {
  const values = new Map<string, unknown>(Object.entries(plan));
  // The plan already holds only the tools' rules it asks for.
  const env = {
    detectedCodingTools: plan.agents,
    detectedPackageManager: plan.packageManager,
    gitAvailable: plan.git,
    insideGitRepository: false,
  };
  const detected: readonly string[] = ["packageManager", "git"];
  const answers: Record<string, unknown> = {};
  for (const key of PLAN_ANSWER_ORDER) {
    if (!values.has(key)) continue;
    if (!answerApplies(key, plan, env)) continue;
    if (detected.includes(key) && !chosen.includes(key as DetectedAnswer)) {
      continue;
    }
    answers[key] = values.get(key);
  }
  return answers;
}

/** A preset's name: one file name, starting with a letter or a number. */
const PRESET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Where the preset `name` is kept: one plain file name, so never outside its folder. */
function presetFile(name: string, settingsFolder: string | undefined): string {
  if (!PRESET_NAME.test(name)) {
    throw new Error(
      `"${name}" can't be a preset name: use letters, numbers, ".", "_" and "-".`
    );
  }
  return path.join(
    settingsFolder ?? nextlySettingsFolder(),
    "presets",
    `${name}.json`
  );
}

/**
 * Whether the preset `name` is already saved, so the review can ask before
 * replacing it. A missing presets folder has none.
 *
 * @experimental
 */
export async function presetExists(
  name: string,
  options: { settingsFolder?: string } = {}
): Promise<boolean> {
  try {
    await stat(presetFile(name, options.settingsFolder));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Saves the plan's answers as the preset `name`: `presets/<name>.json` in
 * the settings folder, made if missing. Written to a temporary file and
 * renamed, so a preset is never left half-written; one of the same name is
 * replaced, so the review asks first (`presetExists`). Returns the file's
 * path.
 *
 * @experimental
 */
export async function savePreset(
  name: string,
  plan: SetupPlan,
  options: { settingsFolder?: string; chosen?: readonly DetectedAnswer[] } = {}
): Promise<string> {
  const file = presetFile(name, options.settingsFolder);
  await mkdir(path.dirname(file), { recursive: true });
  // Its own temporary file each time, so two saves never share one.
  const temporary = `${file}.${randomUUID()}.tmp`;
  const preset = {
    version: PRESET_VERSION,
    answers: presetAnswersOf(plan, options.chosen),
  };
  try {
    await writeFile(temporary, `${JSON.stringify(preset, null, 2)}\n`, {
      flag: "wx",
    });
    await replaceFile(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return file;
}

/**
 * The preset's name for a project: the project's name, unless it ends
 * ".json", which `--preset` reads as a file's path. Such a name ends
 * "-json" instead (`my-site.json` is saved as `my-site-json`), so the
 * command the review prints finds the preset it saved.
 *
 * @experimental
 */
export function presetNameFor(projectName: string): string {
  return projectName.replace(/\.json$/i, "-json");
}

/**
 * What the review says once a preset is saved, and how to use it.
 *
 * @experimental
 */
export function presetSavedMessage(name: string): string {
  return `Saved as preset "${name}". Next time: npx create-nextly-app --preset ${name}`;
}
