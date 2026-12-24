/**
 * The command line's answers for the setup plan: each flag read into the
 * plan's answers, today's spellings (`-t`, `-d`, `--no-skills`) read as
 * their new ones with a notice, a value outside its list refused with the
 * nearest one, and an old spelling that disagrees with its new one refused.
 * What the plan reads from this machine is gathered here too, so the program
 * hands the plan only facts.
 *
 * @experimental
 */
import { existsSync } from "node:fs";
import path from "node:path";

import { invalidChoiceMessage } from "../lib/suggest";
import type {
  CreateNextlyOptions,
  DatabaseType,
  StartTemplate,
} from "../types";
import {
  detectAppPackageManager,
  newProjectPackageManager,
} from "../utils/detect";

import { answerApplies, resolvePlan } from "./resolve";
import {
  AGENT_RULES,
  CODING_TOOLS,
  FEATURES,
  HOSTS,
  IMAGE_STORAGES,
  LANGUAGE_CODE,
  MAIN_LANGUAGE,
  PLAN_DATABASES,
  PLAN_PACKAGE_MANAGERS,
  STARTS,
  type PlanAnswers,
  type PlanDatabase,
  type PlanEnvironment,
  type Start,
} from "./values";

/**
 * The plan's flags as commander parses them, each undefined when not typed.
 * `skills` is false only for `--no-skills`, and `git` is set only when
 * `--git` or `--no-git` was typed.
 */
export interface FlagValues {
  start?: string;
  host?: string;
  db?: string;
  features?: string;
  languages?: string;
  images?: string;
  agents?: string;
  agentRules?: string;
  packageManager?: string;
  git?: boolean;
  template?: string;
  database?: string;
  skills?: boolean;
  approach?: string;
  branch?: string;
}

/** What the command line answered. */
export interface FlagAnswers {
  answers: PlanAnswers;
  /** One line for each old spelling used, naming its new one. */
  notices: string[];
}

/** A command line that can't make a plan, said in one line. */
export class FlagRefusal extends Error {
  override name = "FlagRefusal";
}

/**
 * A choice that was removed, refused (exit 2) rather than read as another:
 * the run stops before anything is written and says where to go instead.
 */
export class RemovedChoice extends Error {
  override name = "RemovedChoice";
}

/** The Blog template's old name, kept only to refuse it with the way on. */
export const REMOVED_BLOG_TEMPLATE: string = "blog";

/**
 * What a run asking for the Blog template is told. It names the guide for
 * writing a site's pages in code and the Website start, the two ways on, and
 * that the run stopped with nothing written.
 */
export const BLOG_REMOVED_MESSAGE: string =
  "The Blog template was removed. To write your own blog pages in code, start Blank " +
  'and follow "Build your front end in code": ' +
  "https://nextlyhq.com/docs/guides/build-your-front-end-in-code. " +
  "For a site you design visually, with a blog among its pages, use --start website. " +
  "Nothing was written.";

/**
 * The refusal for a removed choice among the flags, or undefined when none
 * was given. Checked before anything else a run does, so a removed choice
 * writes, asks and sends nothing.
 */
export function removedChoiceOf(
  flags: Pick<FlagValues, "template">
): string | undefined {
  return flags.template === REMOVED_BLOG_TEMPLATE
    ? BLOG_REMOVED_MESSAGE
    : undefined;
}

/** The old `--database` values, the new ones beside them. */
const DATABASE_VALUES: Readonly<Record<string, PlanDatabase>> = {
  sqlite: "sqlite",
  postgres: "postgres",
  postgresql: "postgres",
  mysql: "mysql",
};

/** The value of a single-choice flag, refused with the nearest if unknown. */
function one<T extends string>(
  flag: string,
  value: string | undefined,
  list: readonly T[]
): T | undefined {
  if (value === undefined) return undefined;
  if (!list.includes(value as T)) {
    throw new FlagRefusal(invalidChoiceMessage(flag, value, list));
  }
  return value as T;
}

/**
 * A list flag's values, comma-separated: each checked against `list`, or
 * `none` alone for an empty list.
 */
function many<T extends string>(
  flag: string,
  value: string | undefined,
  list: readonly T[]
): T[] | undefined {
  if (value === undefined) return undefined;
  const values = splitList(value);
  if (values.includes("none")) {
    if (values.length > 1) {
      throw new FlagRefusal(
        `${flag} none means no ${flag.slice(2)}, so it can't be given with ${values.filter(v => v !== "none").join(", ")}.`
      );
    }
    return [];
  }
  if (values.length === 0) {
    throw new FlagRefusal(
      `${flag} was given no value. Pass a list such as ${list.slice(0, 2).join(",")}, or none.`
    );
  }
  return values.map(item => one(flag, item, list) as T);
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map(item => item.trim())
    .filter(item => item.length > 0);
}

/** `--languages`: language codes, English first whether given or not. */
function languagesFrom(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const codes = splitList(value);
  for (const code of codes) {
    if (!LANGUAGE_CODE.test(code)) {
      throw new FlagRefusal(
        `--languages '${code}' is not a language code such as fr or pt-BR.`
      );
    }
  }
  return codes;
}

/** The notice for an old spelling, naming the new one. */
function renamed(old: string, now: string): string {
  return `${old} is now ${now}; the old spelling keeps working for a few releases.`;
}

/** The notice for `--approach`, which no longer chooses anything. */
const APPROACH_RETIRED =
  "--approach changes nothing now: the schema approach question was retired, because code and the Schema Builder mix freely.";

/** The notice for `--branch`, which chose where a start was downloaded from. */
const BRANCH_RETIRED =
  "--branch changes nothing now: no start is downloaded any more; every start comes with the installer.";

/** Refuses an old spelling and a new one that disagree, naming both. */
function agree<T>(
  oldForm: string,
  oldValue: T | undefined,
  newForm: string,
  newValue: T | undefined,
  same: (a: T, b: T) => boolean = (a, b) => a === b
): void {
  if (oldValue === undefined || newValue === undefined) return;
  if (!same(oldValue, newValue)) {
    throw new FlagRefusal(
      `${oldForm} and ${newForm} disagree. Pass only ${newForm.split(" ")[0]}.`
    );
  }
}

/**
 * The answers the flags give, the old spellings read as the new ones. Throws
 * `FlagRefusal` for a value outside its list, or an old and a new spelling
 * that disagree.
 *
 * @experimental
 */
export function answersFromFlags(flags: FlagValues): FlagAnswers {
  // Before any other check, so `-t blog` is refused as removed whatever
  // else the command line holds.
  const removed = removedChoiceOf(flags);
  if (removed !== undefined) throw new RemovedChoice(removed);

  const notices: string[] = [];
  const answers: PlanAnswers = {
    start: one("--start", flags.start, STARTS),
    host: one("--host", flags.host, HOSTS),
    db: one("--db", flags.db, PLAN_DATABASES),
    features: many("--features", flags.features, FEATURES),
    languages: languagesFrom(flags.languages),
    images: one("--images", flags.images, IMAGE_STORAGES),
    agents: many("--agents", flags.agents, CODING_TOOLS),
    agentRules: one("--agent-rules", flags.agentRules, AGENT_RULES),
    packageManager: one(
      "--package-manager",
      flags.packageManager,
      PLAN_PACKAGE_MANAGERS
    ),
    git: flags.git,
  };

  if (flags.template !== undefined) {
    const start = one("--template", flags.template, STARTS);
    agree(
      `--template ${flags.template}`,
      start,
      `--start ${flags.start}`,
      answers.start
    );
    answers.start = start;
    notices.push(renamed(`--template ${start}`, `--start ${start}`));
  }

  if (flags.database !== undefined) {
    const db = one(
      "--database",
      flags.database,
      Object.keys(DATABASE_VALUES)
    ) as string;
    const mapped = DATABASE_VALUES[db];
    agree(`--database ${db}`, mapped, `--db ${flags.db}`, answers.db);
    answers.db = mapped;
    notices.push(renamed(`--database ${db}`, `--db ${mapped}`));
  }

  if (flags.skills === false) {
    agree(
      "--no-skills",
      [] as readonly string[],
      `--agents ${flags.agents}`,
      answers.agents,
      (a, b) => a.length === b.length
    );
    answers.agents = [];
    notices.push(renamed("--no-skills", "--agents none"));
  }

  // Retired flags still parse for a few releases, choose nothing, and say
  // why, so an old script keeps running.
  if (flags.approach !== undefined) notices.push(APPROACH_RETIRED);
  if (flags.branch !== undefined) notices.push(BRANCH_RETIRED);

  return { answers: definedOnly(answers), notices };
}

/** `answers` without the keys left undefined, so a spread never clears one. */
function definedOnly(answers: PlanAnswers): PlanAnswers {
  return Object.fromEntries(
    Object.entries(answers).filter(([, value]) => value !== undefined)
  );
}

/** The flag that gives each answer, for a notice or a line about it. */
export const FLAG_OF: Readonly<Record<keyof PlanAnswers, string>> = {
  start: "--start",
  host: "--host",
  db: "--db",
  features: "--features",
  languages: "--languages",
  images: "--images",
  agents: "--agents",
  agentRules: "--agent-rules",
  packageManager: "--package-manager",
  git: "--git",
};

/**
 * The run's answers: a preset's, then the flags', each flag winning over the
 * preset's answer. `--languages` beyond English ticks the languages feature
 * beside the start's own, unless `--features` was given without it. Every
 * answer the flags gave that the plan then leaves out is named in a notice,
 * so nothing typed is dropped in silence.
 *
 * @experimental
 */
export function combineAnswers(
  preset: PlanAnswers,
  flags: PlanAnswers,
  env: PlanEnvironment
): { answers: PlanAnswers; notices: string[] } {
  const answers: PlanAnswers = { ...preset, ...flags };
  const extraLanguage = (flags.languages ?? []).some(
    code => code !== MAIN_LANGUAGE
  );
  if (extraLanguage && flags.features === undefined) {
    // The start's own features, as the plan would pre-select them.
    const plan = resolvePlan({ start: answers.start }, env);
    const features =
      answers.features ?? ("features" in plan ? plan.features : []);
    if (!features.includes("languages")) {
      answers.features = [...features, "languages"];
    }
  }

  const notices: string[] = [];
  for (const key of Object.keys(flags) as (keyof PlanAnswers)[]) {
    if (answerApplies(key, answers, env)) continue;
    notices.push(leftOut(key, answers));
  }
  return { answers, notices };
}

/** Why an answer the flags gave is not in the plan. */
function leftOut(key: keyof PlanAnswers, answers: PlanAnswers): string {
  const flag = FLAG_OF[key];
  // The rules follow the coding tools, whatever the start.
  if (key === "agentRules") {
    return `${flag} was left out: no coding tools are set up.`;
  }
  if (answers.start === "plugin") {
    return `${flag} was left out: a Plugin project is asked nothing about hosting, data, features, languages or images.`;
  }
  // A site leaves out only the languages, when its features lack them.
  return "--languages was left out: --features does not include languages. Add languages to --features to keep them.";
}

/**
 * What the plan reads from this machine, for the project going into
 * `folder`: its package manager as the install will pick it (an existing
 * app's own, or its workspace's; a new project's launcher), git, and whether
 * a repository holds it. Coding tools are not detected yet, so all three
 * count as found: the skills a project gets today serve each of them, so a
 * run that asks nothing keeps getting them.
 *
 * @experimental
 */
export async function planEnvironment(
  folder: string,
  options: { existingApp?: boolean } = {},
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<PlanEnvironment> {
  return {
    detectedCodingTools: CODING_TOOLS,
    detectedPackageManager: options.existingApp
      ? await detectAppPackageManager(folder)
      : await newProjectPackageManager(folder, { emptied: false }),
    gitAvailable: onPath("git", env),
    insideGitRepository: insideGitRepository(folder),
  };
}

/** Whether a program by this name is on PATH, without running it. */
function onPath(
  name: string,
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const extensions =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
      : [""];
  return (env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .some(dir =>
      extensions.some(extension => existsSync(path.join(dir, name + extension)))
    );
}

/** Whether `folder`, which may not exist yet, sits inside a git repository. */
export function insideGitRepository(folder: string): boolean {
  let dir = path.resolve(folder);
  for (;;) {
    if (existsSync(path.join(dir, ".git"))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/** The template today's creation code makes for the plan's start. */
export function projectTypeFor(start: Start): StartTemplate {
  // No Website template exists yet: a Website start is made as a Blank one.
  return start === "plugin" ? "plugin" : "blank";
}

/** Today's spelling of the plan's database. */
export function databaseTypeFor(db: PlanDatabase): DatabaseType {
  return db === "postgres" ? "postgresql" : db;
}

/** The plan's spelling of today's database. */
export function planDatabaseOf(database: DatabaseType): PlanDatabase {
  return database === "postgresql" ? "postgres" : database;
}

/**
 * The plan's answers a direct `createNextly` call gives in today's options:
 * the template, the host, the database, and whether the coding agents' skills are
 * added (which serve all three coding tools).
 *
 * @experimental
 */
export function answersOfOptions(
  options: Pick<
    CreateNextlyOptions,
    "projectType" | "database" | "skills" | "host"
  >
): PlanAnswers {
  const { projectType, database, skills, host } = options;
  return definedOnly({
    start: projectType && (projectType === "plugin" ? "plugin" : "blank"),
    // A direct call that names the host is not asked it again.
    host,
    db: database && planDatabaseOf(database),
    agents: skills === undefined ? undefined : skills ? CODING_TOOLS : [],
  });
}
