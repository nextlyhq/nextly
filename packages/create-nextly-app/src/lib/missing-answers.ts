import {
  CODING_TOOLS,
  PLAN_DATABASES,
  STARTS,
  type PlanAnswers,
} from "../plan";
import type { ProjectApproach } from "../types";

import { APPROACHES } from "./choices";

/** What a run without a terminal was told, and what it found on disk. */
export interface AnswersGiven {
  /** `--yes`: every answer not given takes its default. */
  defaults: boolean;
  /** The current directory is a Next.js app Nextly would be added to. */
  existingProject: boolean;
  /** A folder name, or `.`, was given as the first argument. */
  folderGiven: boolean;
  /** The folder the scaffold would write into already holds files. */
  targetNotEmpty: boolean;
  /** How the target folder is named in a message. */
  targetLabel: string;
  /** The setup plan's answers given, by flags or a preset. */
  answers: PlanAnswers;
  /** `--template blog`, which keeps its schema approach question. */
  blog: boolean;
  approach?: ProjectApproach;
  databaseUrl?: string;
}

/**
 * Every answer the run would ask a question for, as the flag that gives it.
 * Asked before anything is written, so a run with no terminal can stop with
 * the whole list rather than fail at the first question, one flag per
 * attempt. These are the answers today's questions ask: how the project
 * starts, its database and connection string, and the coding agents. The
 * plan's other answers are not asked yet, so they take their defaults. An
 * answer only some choices need (the connection string) is named while the
 * choice it depends on is still open, with the choices it applies to.
 */
export function missingAnswers(given: AnswersGiven): string[] {
  const start =
    given.answers.start ??
    (given.defaults || given.existingProject ? "blank" : undefined);
  return [
    ...targetAnswers(given),
    ...(start ? [] : [`--start <${STARTS.join("|")}>`]),
    ...(given.blog && !given.approach && !given.defaults
      ? [`--approach <${APPROACHES.join("|")}> (for the blog template)`]
      : []),
    ...(start === "plugin" ? [] : appAnswers(given)),
  ];
}

/** Where the project goes: the folder, or consent to an existing app. */
function targetAnswers(given: AnswersGiven): string[] {
  if (given.existingProject) {
    return given.defaults
      ? []
      : ["--yes (to add Nextly to the Next.js app in this folder)"];
  }
  const missing: string[] = [];
  if (!given.folderGiven && !given.defaults) {
    missing.push(
      "a project folder as the first argument (create-nextly-app my-app, or . for this folder)"
    );
  }
  // No flag answers this one: emptying or overlaying a folder is never a default.
  if (given.targetNotEmpty) {
    missing.push(
      `a new or empty folder: ${given.targetLabel} already holds files`
    );
  }
  return missing;
}

/** An app's database, its connection string, and the coding agents. */
function appAnswers(given: AnswersGiven): string[] {
  if (given.defaults) return [];
  const { db, agents } = given.answers;
  const missing: string[] = [];
  if (!db) missing.push(`--db <${PLAN_DATABASES.join("|")}>`);
  if (!given.databaseUrl && db !== "sqlite") {
    const stdin =
      "--database-url <url>, or --database-url - to read it from standard input";
    const servers = PLAN_DATABASES.filter(name => name !== "sqlite");
    missing.push(db ? stdin : `${stdin} (for ${servers.join(", ")})`);
  }
  if (agents === undefined) {
    missing.push(
      `--agents <${CODING_TOOLS.join(",")}|none> for the coding agents' skills, or --yes to add them`
    );
  }
  return missing;
}

/** The refusal printed when `missing` is not empty. */
export function missingAnswersMessage(missing: string[]): string {
  return [
    "There is no terminal to ask on, and these answers were not given:",
    ...missing.map(item => `  ${item}`),
    "Pass them, or --yes to take the defaults. Nothing was written.",
  ].join("\n");
}
