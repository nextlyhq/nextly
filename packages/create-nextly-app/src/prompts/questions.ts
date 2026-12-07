/**
 * The guided setup's questions, in the order they are asked, with the agreed
 * words, hints and notes. Whether a question is asked comes from the plan's
 * `answerApplies`, and the answer it starts on from `resolvePlan`, so the
 * questions can never pre-select something other than what `--yes` makes:
 * pressing Enter at every question gives the `--yes` plan.
 *
 * Each question's id is the plan answer it gives, except the project name
 * and the connection string, which sit beside the plan and never in it.
 *
 * @experimental
 */
import { validateProjectNamePromptInput } from "../cli-args";
import { answerApplies, resolvePlan } from "../plan/resolve";
import {
  PLAN_ANSWER_ORDER,
  type PlanAnswers,
  type PlanDatabase,
  type PlanEnvironment,
} from "../plan/values";

import {
  connectionProblem,
  isLocalConnectionString,
  localConnectionString,
  maskConnectionString,
  serverDatabaseLabel,
} from "./connection-question";
import { SQLITE_HINT } from "./database";
import type { FlowAnswers, FlowQuestion } from "./flow/types";
import { languageOptions } from "./languages";
import { DEFAULT_PROJECT_NAME } from "./project-name";

/** What the questions read from the run. */
export interface QuestionsContext {
  env: PlanEnvironment;
  /** `DATABASE_URL`, which an empty connection string takes. */
  databaseUrl: string | undefined;
  /** The folder's name when the run installs in the current folder (`.`). */
  currentFolderName?: string;
  /** Languages given by flag or preset, listed even when the list lacks them. */
  languages?: readonly string[];
}

/** The plan's answers among the flow's: each question is keyed by its answer. */
export function planAnswersOf(answers: FlowAnswers): PlanAnswers {
  const picked: Record<string, unknown> = {};
  for (const key of PLAN_ANSWER_ORDER) {
    if (Object.hasOwn(answers, key)) picked[key] = answers[key];
  }
  return picked;
}

/** A server database's id, for the questions that only a server database has. */
type ServerDatabase = Exclude<PlanDatabase, "sqlite">;

function serverDatabaseOf(answers: FlowAnswers): ServerDatabase {
  return answers.db === "mysql" ? "mysql" : "postgres";
}

/**
 * The guided setup's ten questions: the project name, how to start, where
 * the site runs, the database and its connection string, the features and
 * their languages, where images are kept, and the coding tools and their
 * permission rules. Never email, sample content, the admin account, the
 * package manager or git: the last two are on the review.
 *
 * @experimental
 */
export function guidedQuestions(context: QuestionsContext): FlowQuestion[] {
  const { env } = context;
  // The plan for the answers given so far: every default reads from it.
  const planned = (answers: FlowAnswers) =>
    resolvePlan(planAnswersOf(answers), env);
  const applies = (key: keyof PlanAnswers) => (answers: FlowAnswers) =>
    answerApplies(key, planAnswersOf(answers), env);
  const site = (answers: FlowAnswers) => {
    const plan = planned(answers);
    if (plan.start === "plugin") {
      throw new Error("A Plugin is asked no site question.");
    }
    return plan;
  };
  const projectName = (answers: FlowAnswers) => {
    const name = String(answers.name ?? DEFAULT_PROJECT_NAME).trim();
    if (name === "." || name === "./") {
      return context.currentFolderName ?? DEFAULT_PROJECT_NAME;
    }
    return name.split(/[\\/]/).filter(Boolean).at(-1) ?? DEFAULT_PROJECT_NAME;
  };

  return [
    {
      id: "name",
      section: "Project",
      kind: "text",
      title: "Project name",
      default: DEFAULT_PROJECT_NAME,
      validate: value =>
        value.trim()
          ? validateProjectNamePromptInput(value)
          : "Type a name for the project's folder, or . for this folder.",
    },
    {
      id: "start",
      section: "Project",
      kind: "select",
      title: "How do you want to start?",
      default: "website",
      options: [
        {
          value: "website",
          label: "Website",
          hint: "pages you design visually, with Page Builder, SEO and forms",
        },
        {
          value: "blank",
          label: "Blank",
          hint: "just the CMS; you build the front end in code",
        },
        { value: "plugin", label: "Plugin", hint: "build a plugin for Nextly" },
      ],
    },
    {
      id: "host",
      section: "Hosting and data",
      kind: "select",
      title: "Where will the site run?",
      when: applies("host"),
      default: answers => site(answers).host,
      options: [
        {
          value: "unsure",
          label: "Not sure yet",
          hint: "you can deploy anywhere later",
        },
        { value: "vercel", label: "Vercel" },
        { value: "server", label: "My own server or Docker" },
      ],
    },
    {
      id: "db",
      section: "Hosting and data",
      kind: "select",
      title: "Database",
      when: applies("db"),
      default: answers => site(answers).db,
      note: answers =>
        answers.host === "vercel"
          ? "On Vercel, SQLite cannot keep your data, so PostgreSQL is pre-selected."
          : undefined,
      options: [
        { value: "sqlite", label: "SQLite", hint: SQLITE_HINT },
        { value: "postgres", label: "PostgreSQL" },
        { value: "mysql", label: "MySQL" },
      ],
    },
    {
      id: "conn",
      section: "Hosting and data",
      kind: "text",
      title: answers =>
        `${serverDatabaseLabel(serverDatabaseOf(answers))} connection string`,
      when: answers => applies("db")(answers) && answers.db !== "sqlite",
      default: answers =>
        localConnectionString(serverDatabaseOf(answers), projectName(answers)),
      note: "Continue tests the connection before anything is created.",
      // The local address it starts on holds no secret, so it reads as
      // submitted; anything typed is masked as a login may be.
      mask: value =>
        maskConnectionString(value, !isLocalConnectionString(value)),
      answerText: value => maskConnectionString(value),
      validate: (value, answers) =>
        connectionProblem(
          value,
          serverDatabaseOf(answers),
          context.databaseUrl
        ),
    },
    {
      id: "features",
      section: "Features",
      kind: "multiselect",
      title: "Features",
      when: applies("features"),
      default: answers => site(answers).features,
      note: "Anything you leave out can be added later with one command: nextly plugins add.",
      options: [
        {
          value: "page-builder",
          label: "Page Builder",
          hint: "design pages visually",
        },
        { value: "seo", label: "SEO", hint: "titles, sitemaps and redirects" },
        { value: "forms", label: "Forms", hint: "contact and sign-up forms" },
        {
          value: "languages",
          label: "More than one language",
          hint: "translate your content",
        },
      ],
    },
    {
      id: "languages",
      section: "Features",
      kind: "multiselect",
      title: "Which languages?",
      when: applies("languages"),
      default: answers => site(answers).languages,
      // English and at least one more: this is asked only for a site in
      // more than one language.
      filterable: {
        locked: ["en"],
        atLeast: {
          count: 2,
          message: "Pick at least one more language, or go Back.",
        },
      },
      options: languageOptions(context.languages),
    },
    {
      id: "images",
      section: "Features",
      kind: "select",
      title: "Where are uploaded images kept?",
      when: applies("images"),
      default: answers => site(answers).images,
      note: answers =>
        answers.host === "vercel"
          ? "Vercel does not keep files written to the project folder, so Vercel Blob is pre-selected."
          : undefined,
      options: [
        { value: "local", label: "This project’s folder" },
        { value: "vercel-blob", label: "Vercel Blob" },
        { value: "s3", label: "Amazon S3" },
        { value: "uploadthing", label: "UploadThing" },
        {
          value: "later",
          label: "Decide later",
          hint: "kept in the project folder for now",
        },
      ],
    },
    {
      id: "agents",
      section: "Coding tools",
      kind: "multiselect",
      title: "Set up coding tools?",
      default: answers => planned(answers).agents,
      options: [
        { value: "claude-code", label: "Claude Code" },
        { value: "cursor", label: "Cursor" },
        { value: "codex", label: "Codex" },
      ],
    },
    {
      id: "agentRules",
      section: "Coding tools",
      kind: "select",
      title: "Add their permission rules?",
      when: applies("agentRules"),
      default: answers => planned(answers).agentRules ?? "yes",
      note: "Reading commands run without asking; risky commands on a live site always ask first.",
      options: [
        { value: "yes", label: "Yes", hint: "recommended" },
        { value: "no", label: "No" },
      ],
    },
  ];
}
