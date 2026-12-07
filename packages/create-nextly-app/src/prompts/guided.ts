/**
 * The guided setup on a terminal: the questions, then the review, until the
 * person chooses Create project or cancels. It asks only what the flags or a
 * preset left open; the rest are on the review with "Change". After the
 * project name it asks today's folder question when the folder has files,
 * and after the connection string it tests the connection before the next
 * question. It writes nothing but a saved preset: what is made is the
 * caller's, from the answers it returns.
 *
 * @experimental
 */
import path from "node:path";

import pc from "picocolors";

import { resolveProjectArg } from "../cli-args";
import type { ConnectionOutcome } from "../connection-test/prompt";
import type { ServerDialect } from "../connection-test/types";
import {
  presetNameFor,
  presetSavedMessage,
  savePreset,
} from "../plan/preset-save";
import { resolvePlan } from "../plan/resolve";
import {
  PLAN_PACKAGE_MANAGERS,
  type PackageManager,
  type PlanAnswers,
  type PlanEnvironment,
  type SetupPlan,
} from "../plan/values";
import { planWarnings, type PlanFindings } from "../plan/warnings";
import { changeAnswer, resetsOf } from "../review/change";
import { gitRowText, reviewModel } from "../review/model";
import { askReview } from "../review/prompt";
import type { ReviewItem } from "../review/screen";

import { connectionStringOf } from "./connection-question";
import {
  createPromptFlow,
  resolveFlow,
  terminalAsker,
  type Asker,
  type FlowAnswers,
  type FlowQuestion,
} from "./flow";
import type { FlowTerminal } from "./flow/ask";
import type { PromptFlow, PromptFlowResult } from "./flow/flow";
import { sameAnswer } from "./flow/progress";
import type { FlowValue, SelectQuestion } from "./flow/types";
import { guidedQuestions, planAnswersOf } from "./questions";

/** The project's folder and what its folder question answered. */
export interface FolderChoice {
  projectName: string;
  installInCwd: boolean;
  dir: string;
  /** The folder has files the person chose to keep or clear. */
  allowExistingTarget: boolean;
  /** Set when the person chose to clear it: done only when creating. */
  clearTargetDir?: string;
}

/** @experimental */
export interface GuidedSetupOptions {
  cwd: string;
  /** The folder the command line named, its folder question answered. */
  folder?: FolderChoice;
  /** The answers the flags or a preset gave: not asked, shown on the review. */
  given: PlanAnswers;
  /** `--database-url`: not asked, tested before the review. */
  connectionString?: string;
  /** `DATABASE_URL`, which an empty connection-string answer takes. */
  databaseUrl?: string;
  /** The name a project installed in the current folder gets. */
  currentFolderName: string;
  /** What the plan reads from this machine for a project in `dir`. */
  environmentFor(dir: string, emptied: boolean): Promise<PlanEnvironment>;
  isNotEmpty(dir: string): Promise<boolean>;
  /** Today's folder-not-empty question. */
  folderConflict(label: string): Promise<"cancel" | "remove" | "ignore">;
  /** Tests the connection, offering to retry, change it or go back. */
  connect(
    dialect: "postgresql" | "mysql",
    url: string
  ): Promise<ConnectionOutcome>;
  /** Whether usage data is sent for this run, for the review's row. */
  usageData: boolean;
  terminal: Required<FlowTerminal>;
  settingsFolder?: string;
}

/** @experimental */
export type GuidedSetupResult =
  | {
      status: "create";
      folder: FolderChoice;
      /** Every plan answer, the package manager and git as the plan has them. */
      answers: PlanAnswers;
      /** What the person chose on the review, beyond the flags. */
      chosen: { packageManager?: PackageManager; git?: boolean };
      plan: SetupPlan;
      connectionString?: string;
      findings: PlanFindings;
    }
  | { status: "cancelled" };

/** The flags' answers as the flow holds them; the package manager and git are the review's. */
function flowAnswersOf(given: PlanAnswers): Record<string, FlowValue> {
  const answers: Record<string, FlowValue> = {};
  for (const [key, value] of Object.entries(given)) {
    if (key === "packageManager" || key === "git") continue;
    if (typeof value === "string" || Array.isArray(value)) {
      answers[key] = value as FlowValue;
    }
  }
  return answers;
}

/**
 * The answers a person chose away from their defaults, which a run of the
 * flow is given back: an answer left on its default keeps following the
 * answers before it.
 */
function chosenAnswers(
  questions: readonly FlowQuestion[],
  answers: FlowAnswers,
  fixed: FlowAnswers
): Record<string, FlowValue> {
  const { shown, defaults } = resolveFlow(questions, answers);
  const chosen: Record<string, FlowValue> = {};
  for (const question of shown) {
    if (Object.hasOwn(fixed, question.id)) continue;
    const value = answers[question.id];
    if (value !== undefined && !sameAnswer(value, defaults[question.id])) {
      chosen[question.id] = value;
    }
  }
  return chosen;
}

const without = (answers: FlowAnswers, ids: readonly string[]) =>
  Object.fromEntries(
    Object.entries(answers).filter(([id]) => !ids.includes(id))
  );

/** The folder a project-name answer names, before its folder question. */
function folderFor(
  value: string,
  cwd: string,
  currentFolderName: string
): FolderChoice {
  const typed = value.trim();
  const resolved = resolveProjectArg(typed);
  if (resolved.installInCwd) {
    return {
      projectName: currentFolderName,
      installInCwd: true,
      dir: cwd,
      allowExistingTarget: false,
    };
  }
  const projectName = resolved.projectName ?? typed;
  return {
    projectName,
    installInCwd: false,
    dir: path.join(cwd, projectName),
    allowExistingTarget: false,
  };
}

/** What a step of the review loop decided: go on with these answers, or end. */
type Step =
  | { status: "again"; answers: Record<string, FlowValue> }
  | { status: "flow"; result: PromptFlowResult }
  | { status: "end"; result: GuidedSetupResult };

/** The flow's answers and the questions it showed, once it reached the review. */
type Reached = Extract<PromptFlowResult, { status: "review" }>;

/** One run of the guided setup: its answers so far, its folder and its test. */
class GuidedSession {
  private readonly questions: FlowQuestion[];
  private readonly flow: PromptFlow;
  private folder: FolderChoice | undefined;
  private fixed: Record<string, FlowValue>;
  private readonly chosen: { packageManager?: PackageManager; git?: boolean };
  /** The string that last connected, and what the test found there. */
  private tested:
    | { dialect: ServerDialect; url: string; findings: PlanFindings }
    | undefined;
  /**
   * The asker for the lines drawn since anything else was said: answered
   * lines are cleared on Back only while nothing was drawn below them.
   */
  private segment: Asker;
  private message: string | undefined;
  /** Set when a failed connection test was answered "Back to the database question". */
  private databaseBackAsked = false;

  constructor(
    private readonly options: GuidedSetupOptions,
    private env: PlanEnvironment
  ) {
    this.questions = guidedQuestions({
      env,
      databaseUrl: options.databaseUrl,
      currentFolderName: options.currentFolderName,
      ...(options.given.languages
        ? { languages: options.given.languages }
        : {}),
    });
    this.folder = options.folder;
    this.fixed = flowAnswersOf(options.given);
    if (this.folder) {
      this.fixed.name = this.folder.installInCwd
        ? "."
        : this.folder.projectName;
    }
    if (options.connectionString !== undefined) {
      this.fixed.conn = options.connectionString;
    }
    this.chosen = {
      packageManager: options.given.packageManager,
      git: options.given.git,
    };
    this.segment = terminalAsker(options.terminal);
    this.flow = createPromptFlow(this.questions, {
      ask: this.ask,
      reset: (id, value, answers) => resetsOf(answers, id, value),
    });
  }

  private fresh(): void {
    this.segment = terminalAsker(this.options.terminal);
  }

  /** Every question goes through here: the folder question follows the
   * name, and the connection test follows the connection string. */
  readonly ask: Asker = async (question, context) => {
    const outcome = await this.segment(question, context);
    if (outcome.action !== "continue") return outcome;
    if (question.id === "name") {
      const folder = await this.chooseFolder(String(outcome.value));
      return folder === "cancel" ? { action: "cancel" } : outcome;
    }
    if (question.id !== "conn") return outcome;
    const tested = await this.testConnection(
      context.answers,
      String(outcome.value)
    );
    if (tested.status === "ok")
      return { action: "continue", value: tested.url };
    if (tested.status === "cancel") return { action: "cancel" };
    this.databaseBackAsked = true;
    // The database question is asked again even when a flag gave it: the
    // run holds this very object of given answers, so taking the database
    // and the string out of it lets its Back stop at the database.
    delete this.fixed.db;
    delete this.fixed.conn;
    return { action: "back", value: outcome.value };
  };

  /** The folder a project name answers, its folder question asked if due. */
  private async chooseFolder(value: string): Promise<"ok" | "cancel"> {
    const next = folderFor(
      value,
      this.options.cwd,
      this.options.currentFolderName
    );
    if (this.folder?.dir === next.dir) return "ok";
    if (await this.options.isNotEmpty(next.dir)) {
      this.fresh();
      const choice = await this.options.folderConflict(
        next.installInCwd ? "the current directory" : `"${next.projectName}"`
      );
      this.fresh();
      if (choice === "cancel") return "cancel";
      next.allowExistingTarget = true;
      if (choice === "remove") next.clearTargetDir = next.dir;
    }
    this.folder = next;
    this.env = await this.options.environmentFor(
      next.dir,
      next.clearTargetDir !== undefined
    );
    return "ok";
  }

  /** Tests a connection-string answer; the string it connected with, or where to go. */
  private async testConnection(
    answers: FlowAnswers,
    value: string
  ): Promise<
    { status: "ok"; url: string } | { status: "back" } | { status: "cancel" }
  > {
    const url = connectionStringOf(value, this.options.databaseUrl);
    const dialect: ServerDialect =
      answers.db === "mysql" ? "mysql" : "postgresql";
    // A string is tested again for another database, even if it is unchanged.
    if (this.tested?.url === url && this.tested.dialect === dialect) {
      return { status: "ok", url };
    }
    this.fresh();
    const outcome = await this.options.connect(dialect, url);
    this.fresh();
    if (outcome.outcome !== "connected") return { status: outcome.outcome };
    const { existingTables } = outcome.result;
    this.tested = {
      dialect,
      url: outcome.url,
      findings: existingTables ? { existingTables } : {},
    };
    return { status: "ok", url: outcome.url };
  }

  /** Runs the questions, then the review, until Create project or a cancel. */
  async run(): Promise<GuidedSetupResult> {
    let result = await this.flow.run({ fixed: this.fixed });
    for (;;) {
      if (result.status === "cancelled") return { status: "cancelled" };
      const step = await this.reviewStep(result);
      if (step.status === "end") return step.result;
      result =
        step.status === "flow"
          ? step.result
          : { ...result, answers: step.answers };
    }
  }

  /**
   * One pass of the review: its folder and connection checked first, then
   * shown, then what was chosen on it done.
   */
  private async reviewStep(reached: Reached): Promise<Step> {
    let answers = reached.answers;
    // A name left by Skip to review gets its folder checked too; one
    // already checked is passed at once.
    if ((await this.chooseFolder(String(answers.name))) === "cancel") {
      return this.cancelled();
    }
    // The review never opens on a string that has not connected.
    if (typeof answers.conn === "string") {
      const connected = await this.testConnection(answers, answers.conn);
      if (connected.status === "cancel") return this.cancelled();
      if (connected.status === "back") {
        return { status: "flow", result: await this.backToDatabase(answers) };
      }
      answers = { ...answers, conn: connected.url };
      // A flag's string replaced at its test stays replaced after Back.
      if (Object.hasOwn(this.fixed, "conn")) this.fixed.conn = connected.url;
    }
    const plan = resolvePlan(
      { ...planAnswersOf(answers), ...definedOf(this.chosen) },
      this.env
    );
    const outcome = await askReview(
      this.modelOf(answers, plan),
      this.options.terminal,
      this.message
    );
    this.message = undefined;
    // What is asked after the review draws below the lines already there.
    this.fresh();
    if (outcome.action === "cancel") return this.cancelled();
    return this.choose(outcome.item, answers, plan);
  }

  private findingsFor(answers: FlowAnswers): PlanFindings {
    return typeof answers.conn === "string" && this.tested
      ? this.tested.findings
      : {};
  }

  private modelOf(answers: FlowAnswers, plan: SetupPlan) {
    return reviewModel({
      shown: resolveFlow(this.questions, answers).shown,
      answers,
      plan,
      env: this.env,
      usageData: this.options.usageData,
      warnings: planWarnings(plan, this.findingsFor(answers)).map(
        warning => warning.message
      ),
    });
  }

  /** Does what was chosen on the review. */
  private async choose(
    item: ReviewItem,
    answers: Record<string, FlowValue>,
    plan: SetupPlan
  ): Promise<Step> {
    if (item.kind === "change") return this.change(item.id, answers, plan);
    switch (item.action) {
      case "create":
        return { status: "end", result: this.created(answers, plan) };
      case "save":
        await this.save(plan);
        return { status: "again", answers };
      case "back":
        return { status: "flow", result: await this.backToLast(answers) };
    }
  }

  private created(answers: FlowAnswers, plan: SetupPlan): GuidedSetupResult {
    return {
      status: "create",
      folder: this.folder as FolderChoice,
      // The package manager and git as the review showed them, read from the
      // folder chosen here, which the caller's own reading may not be.
      answers: {
        ...planAnswersOf(answers),
        packageManager: plan.packageManager,
        git: plan.git,
      },
      chosen: definedOf(this.chosen),
      plan,
      ...(typeof answers.conn === "string"
        ? { connectionString: answers.conn }
        : {}),
      findings: this.findingsFor(answers),
    };
  }

  /** Saves the preset, saying so above the review, which opens again. */
  private async save(plan: SetupPlan): Promise<void> {
    const name = presetNameFor((this.folder as FolderChoice).projectName);
    try {
      await savePreset(
        name,
        plan,
        this.options.settingsFolder === undefined
          ? {}
          : { settingsFolder: this.options.settingsFolder }
      );
      this.options.terminal.output.write(
        `${pc.green("◇")} ${presetSavedMessage(name)}\n`
      );
      this.fresh();
    } catch (error) {
      this.message = `The preset could not be saved: ${(error as Error).message}`;
    }
  }

  /** Back on the review: the last question shown, asked again even if a flag answered it. */
  private backToLast(answers: FlowAnswers): Promise<PromptFlowResult> {
    const shown = resolveFlow(this.questions, answers).shown;
    const last = shown.at(-1)?.id ?? "name";
    this.fixed = without(this.fixed, [last]);
    return this.flow.run({
      given: {
        ...chosenAnswers(this.questions, answers, this.fixed),
        [last]: answers[last],
      },
      fixed: this.fixed,
      startAt: last,
    });
  }

  /** A connection test's "Back to the database question". */
  private backToDatabase(answers: FlowAnswers): Promise<PromptFlowResult> {
    this.fixed = without(this.fixed, ["db", "conn"]);
    return this.flow.run({
      given: chosenAnswers(this.questions, answers, this.fixed),
      fixed: this.fixed,
      startAt: "db",
    });
  }

  /** "Change" on a row: the package manager or git, or a question and what follows it. */
  private async change(
    id: string,
    answers: Record<string, FlowValue>,
    plan: SetupPlan
  ): Promise<Step> {
    if (id === "packageManager" || id === "git") {
      const detected = await askDetected(id, plan, this.env, this.ask);
      if (detected === "cancel") return this.cancelled();
      Object.assign(this.chosen, detected);
      return { status: "again", answers };
    }
    this.databaseBackAsked = false;
    const changed = await changeAnswer(this.questions, answers, id, this.ask);
    if (changed.status === "cancel") return this.cancelled();
    // A failed test's "Back to the database question" on the string being
    // changed goes there, where Esc would return to the review.
    if (changed.status === "kept" && this.databaseBackAsked) {
      return { status: "flow", result: await this.backToDatabase(answers) };
    }
    if (changed.status === "kept") return { status: "again", answers };
    this.fixed = without(this.fixed, changed.touched);
    return { status: "again", answers: changed.answers };
  }

  private cancelled(): Step {
    return { status: "end", result: this.flow.cancel({ at: "review" }) };
  }
}

/**
 * Runs the guided setup until Create project or a cancel.
 *
 * @experimental
 */
export async function runGuidedSetup(
  options: GuidedSetupOptions
): Promise<GuidedSetupResult> {
  const env = await options.environmentFor(
    options.folder?.dir ?? options.cwd,
    options.folder?.clearTargetDir !== undefined
  );
  return new GuidedSession(options, env).run();
}

/** The values that are set, so a spread never clears an answer. */
function definedOf<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

/** The package manager or git, asked as a one-question select from the review. */
async function askDetected(
  id: "packageManager" | "git",
  plan: SetupPlan,
  env: PlanEnvironment,
  ask: Asker
): Promise<{ packageManager?: PackageManager; git?: boolean } | "cancel"> {
  const question: SelectQuestion =
    id === "packageManager"
      ? {
          id,
          section: "Project",
          kind: "select",
          title: "Package manager",
          default: plan.packageManager,
          options: PLAN_PACKAGE_MANAGERS.map(manager => ({
            value: manager,
            label: manager,
            ...(manager === env.detectedPackageManager
              ? { hint: "the one this was run with" }
              : {}),
          })),
        }
      : {
          id,
          section: "Project",
          kind: "select",
          title: "Git repository",
          default: plan.git ? "yes" : "no",
          options: [
            { value: "yes", label: "Yes, with a first commit" },
            { value: "no", label: gitRowText(false, env) },
          ],
        };
  const value = plan[id === "git" ? "git" : "packageManager"];
  const outcome = await ask(question, {
    progress: "DETECTED",
    first: false,
    before: [],
    answers: {},
    value: id === "git" ? (value ? "yes" : "no") : String(value),
  });
  if (outcome.action === "cancel") return "cancel";
  if (outcome.action === "back") return {};
  return id === "git"
    ? { git: outcome.value === "yes" }
    : { packageManager: outcome.value as PackageManager };
}
