/**
 * Presets: a project's answers kept to start the next one from. A saved
 * preset lives in the person's Nextly settings folder, one file per preset
 * under `presets/`; a team's preset is any file, passed by its path. Both
 * have one format, versioned, with its JSON Schema published with the
 * package as `create-nextly-app/preset.schema.json`:
 *
 * ```json
 * { "version": 1, "answers": { "start": "blank", "db": "postgres" } }
 * ```
 *
 * A preset holds answers only, never the project's name or a connection
 * string: a key it doesn't know is refused by name, so a secret can't ride
 * in under another name either.
 *
 * @experimental
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { nextlySettingsFolder } from "@nextlyhq/telemetry/settings-folder";

import { resolvePlan } from "./resolve";
import { CODING_TOOLS, PLAN_ANSWER_ORDER, type PlanAnswers } from "./values";

/** The preset format this release writes and reads. */
export const PRESET_VERSION = 1 as const;

/** A preset's answers as read from its file, before they are checked. */
export type RawAnswers = Readonly<Record<string, unknown>>;

/**
 * The format's versions: the current one, and how to bring a preset of each
 * earlier version up to the next. A later release that changes the format
 * adds a step here, so a preset saved by an earlier release still reads.
 *
 * @experimental
 */
export interface PresetFormat {
  current: number;
  upgrades: Readonly<Record<number, (answers: RawAnswers) => RawAnswers>>;
}

/** @experimental */
export const PRESET_FORMAT: PresetFormat = {
  current: PRESET_VERSION,
  upgrades: {},
};

/** The keys a preset file may hold at its top level. */
const FILE_KEYS = ["$schema", "version", "answers"];

/** A preset that can't be read, said in one line naming it. */
export class PresetRefusal extends Error {
  override name = "PresetRefusal";
}

/**
 * The answers in a preset file's text, brought up to the current format.
 * `label` names the preset in a refusal. Throws `PresetRefusal` for text
 * that is not a preset of a known version, a key it doesn't know, or an
 * answer outside its list.
 *
 * @experimental
 */
export function parsePreset(
  text: string,
  label: string,
  format: PresetFormat = PRESET_FORMAT
): PlanAnswers {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PresetRefusal(`The preset ${label} is not JSON.`);
  }
  if (!isRecord(parsed)) {
    throw new PresetRefusal(`The preset ${label} is not a JSON object.`);
  }
  refuseUnknown(label, Object.keys(parsed), FILE_KEYS, "key");
  const { version, answers } = parsed;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new PresetRefusal(
      `The preset ${label} has no format version: it needs "version": ${format.current}.`
    );
  }
  if (version > format.current) {
    throw new PresetRefusal(
      `The preset ${label} is format version ${version}, newer than this create-nextly-app reads (${format.current}). Run a newer create-nextly-app.`
    );
  }
  if (answers !== undefined && !isRecord(answers)) {
    throw new PresetRefusal(
      `The preset ${label}'s "answers" is not a JSON object.`
    );
  }
  let current: RawAnswers = answers ?? {};
  for (let from = version; from < format.current; from++) {
    const upgrade = format.upgrades[from];
    if (upgrade) current = upgrade(current);
  }
  refuseUnknown(label, Object.keys(current), PLAN_ANSWER_ORDER, "answer");
  const checked = current as PlanAnswers;
  try {
    // The plan's own checks, so a preset and a flag are held to one list.
    resolvePlan(checked, {
      detectedCodingTools: CODING_TOOLS,
      detectedPackageManager: "npm",
      gitAvailable: false,
      insideGitRepository: false,
    });
  } catch (error) {
    throw new PresetRefusal(
      `The preset ${label} holds an answer outside its list: ${(error as Error).message}`
    );
  }
  return checked;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refuseUnknown(
  label: string,
  keys: readonly string[],
  known: readonly string[],
  what: string
): void {
  const unknown = keys.filter(key => !known.includes(key));
  if (unknown.length === 0) return;
  // The article follows the word: "a key", "an answer".
  const one = `${/^[aeiou]/i.test(what) ? "an" : "a"} ${what}`;
  throw new PresetRefusal(
    `The preset ${label} holds ${unknown.length === 1 ? one : `${what}s`} it doesn't know: ${unknown.join(", ")}. ` +
      `A preset holds only ${known.filter(key => key !== "$schema").join(", ")}.`
  );
}

/** Where saved presets live: `presets/` in the person's settings folder. */
function presetsFolder(
  settingsFolder: string = nextlySettingsFolder()
): string {
  return path.join(settingsFolder, "presets");
}

/**
 * Whether `--preset`'s value names a file: it has a folder separator or
 * ends `.json`. Anything else is the name of a saved preset.
 */
function namesAFile(value: string): boolean {
  return /[\\/]/.test(value) || value.toLowerCase().endsWith(".json");
}

/**
 * The answers of the preset `--preset` names: a file, read from `cwd`, or a
 * preset saved in the person's settings folder. Throws `PresetRefusal` for
 * one that doesn't exist (naming the saved ones) or can't be read.
 *
 * @experimental
 */
export async function readPreset(
  value: string,
  options: { cwd: string; settingsFolder?: string }
): Promise<PlanAnswers> {
  if (namesAFile(value)) {
    const file = path.resolve(options.cwd, value);
    return parsePreset(await readOrRefuse(file, `file ${value}`), value);
  }
  const folder = presetsFolder(options.settingsFolder);
  const file = path.join(folder, `${value}.json`);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) {
    const saved = await savedPresets(folder);
    throw new PresetRefusal(
      `There is no saved preset "${value}". ` +
        (saved.length > 0
          ? `Saved presets: ${saved.join(", ")}.`
          : `None is saved in ${folder}.`) +
        " For a preset file, pass its path, such as ./team.json."
    );
  }
  return parsePreset(text, `"${value}"`);
}

async function readOrRefuse(file: string, label: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch {
    throw new PresetRefusal(`The preset ${label} could not be read.`);
  }
}

/** The names of the presets saved in `folder`. */
async function savedPresets(folder: string): Promise<string[]> {
  const entries = await readdir(folder).catch(() => [] as string[]);
  return entries
    .filter(entry => entry.endsWith(".json"))
    .map(entry => entry.slice(0, -".json".length))
    .sort();
}
