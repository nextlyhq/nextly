/**
 * The env vars a plugin reads, added to the project's env files without
 * overwriting anything, and never with a value.
 *
 * The files are those the installer writes for a new project: `.env`, the
 * local file, and `.env.example`, which a project commits to say what it
 * needs. A project that has a `.env.local` gets the new names there instead
 * of in `.env`, since a person who keeps one keeps their own values in it.
 * A variable counts as set when any env file Next.js reads gives it a value,
 * in any mode: `.env`, `.env.local`, `.env.<mode>` or `.env.<mode>.local`.
 * One that is set is left as it is, and is not added anywhere: an empty line
 * in `.env.local` would shadow a value `.env.production` gives it in a
 * build. A line that names a variable already with no value is left too.
 *
 * Nextly knows no value for any variable: each name goes in empty, with its
 * description in a comment above it, for the person to fill in. A secret's
 * comment says where to set it for a deploy. Values read from the files are
 * used only to tell whether a name has one, and are never printed.
 *
 * @module cli/commands/plugins-add/env-vars
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { parse } from "dotenv";

import type { PluginPackageDeclaration } from "../../../plugins/declaration/format";
import { CLI_MODES } from "../../environment";

import { outsideProject } from "./project-files";

/** A variable as the declaration gives it. */
export type DeclaredEnvVar = NonNullable<
  PluginPackageDeclaration["env"]
>[number];

/** The env file a project commits to say what it needs. */
export const EXAMPLE_ENV_FILE = ".env.example";

/**
 * The files whose values count as set: every file Next.js reads, in any of
 * the modes the CLI and the app run in, the local ones first.
 */
const VALUE_FILES = [
  ".env.local",
  ".env",
  ...CLI_MODES.flatMap(mode => [`.env.${mode}.local`, `.env.${mode}`]),
];

/** Where a secret is set for a deploy, as its comment and the plan say it. */
export const SECRET_DEPLOY_NOTE =
  "for a deploy, set it in your host's environment settings, never in a committed file";

/**
 * One variable in the plan: `add`, added to the local and example files
 * without a value, to fill in; `set`, given a value already by `.env` or
 * `.env.local`, left as it is; `by-hand`, an env file is a link that leads
 * outside the project, so the person adds it, as `reason` says.
 */
export interface PlannedEnvVar {
  name: string;
  /** The local env file it goes to, or is set in. */
  file: string;
  description: string;
  required: boolean;
  secret: boolean;
  change: "add" | "set" | "by-hand";
  reason: string | null;
}

/** The text of `file` in the project, or nothing where there is none. */
async function textOf(cwd: string, file: string): Promise<string | undefined> {
  return readFile(join(cwd, file), "utf8").catch(() => undefined);
}

/** The local env file new names go to: `.env.local` where the project has one, else `.env`. */
async function localEnvFile(cwd: string): Promise<".env.local" | ".env"> {
  return (await textOf(cwd, ".env.local")) === undefined
    ? ".env"
    : ".env.local";
}

/** Each name an env file gives a value, with the first file that gives it. */
async function setNames(cwd: string): Promise<Map<string, string>> {
  const set = new Map<string, string>();
  for (const file of VALUE_FILES) {
    const text = await textOf(cwd, file);
    if (text === undefined) continue;
    for (const [name, value] of Object.entries(parse(text))) {
      if (value.trim() !== "" && !set.has(name)) set.set(name, file);
    }
  }
  return set;
}

/** The names a file's text writes as a variable, with a value or without one. */
function namesIn(text: string): Set<string> {
  return new Set(Object.keys(parse(text)));
}

/** The env files that lead outside the project, as the reason the person adds the names. */
async function linkedOut(
  cwd: string,
  files: readonly string[]
): Promise<string | null> {
  for (const file of files) {
    if (await outsideProject(cwd, file)) {
      return `${file} is a link that leads outside the project, which Nextly never writes to`;
    }
  }
  return null;
}

/** Each declared variable, and what adding the plugin does with it. */
export async function plannedEnvVars(
  cwd: string,
  declared: readonly DeclaredEnvVar[]
): Promise<PlannedEnvVar[]> {
  if (declared.length === 0) return [];
  const local = await localEnvFile(cwd);
  const set = await setNames(cwd);
  const outside = await linkedOut(cwd, [local, EXAMPLE_ENV_FILE]);
  return declared.map(variable => {
    const setIn = set.get(variable.name);
    const base = {
      name: variable.name,
      description: variable.description,
      required: variable.required,
      secret: variable.secret,
    };
    if (setIn !== undefined) {
      return { ...base, file: setIn, change: "set" as const, reason: null };
    }
    return outside === null
      ? { ...base, file: local, change: "add" as const, reason: null }
      : { ...base, file: local, change: "by-hand" as const, reason: outside };
  });
}

/** A description on one comment line: a line break in it would start a line of its own. */
function oneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
}

/** The lines that add `variable`: its description, a secret's note, and its name with no value. */
function linesFor(variable: DeclaredEnvVar): string[] {
  return [
    `# ${oneLine(variable.description)}`,
    ...(variable.secret ? [`# Secret: ${SECRET_DEPLOY_NOTE}.`] : []),
    `${variable.name}=`,
  ];
}

/** `text` with `lines` added at its end, after a blank line. */
function appended(text: string, lines: readonly string[]): string {
  if (text === "") return `${lines.join("\n")}\n`;
  const ended = text.endsWith("\n") ? text : `${text}\n`;
  return `${ended}\n${lines.join("\n")}\n`;
}

/**
 * What adding the variables did: each name added, each kept as set, the
 * files it wrote, and, where an env file can't be written, the names left to
 * the person and why.
 */
export interface EnvVarsAdded {
  added: string[];
  kept: string[];
  files: string[];
  left: { names: string[]; reason: string } | null;
}

/**
 * Adds each declared variable that has no value to the local env file and to
 * `.env.example`, after a line naming the plugin, leaving every line already
 * there as it is. A variable `.env` or `.env.local` gives a value is kept; a
 * name a file writes already, with or without a value, is not written to
 * that file again. Where an env file leads outside the project, nothing is
 * written, and the names are left to the person, as the plan says.
 */
export async function addEnvVars(
  cwd: string,
  packageName: string,
  declared: readonly DeclaredEnvVar[]
): Promise<EnvVarsAdded> {
  const planned = await plannedEnvVars(cwd, declared);
  const kept = planned
    .filter(variable => variable.change === "set")
    .map(variable => variable.name);
  const blocked = planned.filter(variable => variable.change === "by-hand");
  if (blocked.length > 0) {
    return {
      added: [],
      kept,
      files: [],
      left: {
        names: blocked.map(variable => variable.name),
        reason: blocked[0]?.reason ?? "an env file can't be written",
      },
    };
  }
  const toAdd = declared.filter(variable =>
    planned.some(each => each.name === variable.name && each.change === "add")
  );
  const result: EnvVarsAdded = {
    added: toAdd.map(variable => variable.name),
    kept,
    files: [],
    left: null,
  };
  if (toAdd.length === 0) return result;
  for (const file of [await localEnvFile(cwd), EXAMPLE_ENV_FILE]) {
    const text = (await textOf(cwd, file)) ?? "";
    const present = namesIn(text);
    const missing = toAdd.filter(variable => !present.has(variable.name));
    if (missing.length === 0) continue;
    const lines = [
      `# Added by nextly plugins add ${packageName}`,
      ...missing.flatMap(linesFor),
    ];
    await writeFile(join(cwd, file), appended(text, lines));
    result.files.push(file);
  }
  return result;
}
