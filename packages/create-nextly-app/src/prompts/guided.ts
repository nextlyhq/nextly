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
import type {
  ConnectionOutcome,
  ConnectionPromptIO,
} from "../connection-test/prompt";
import type { ServerDialect } from "../connection-test/types";
import {
  presetExists,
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
import { GIT_PLANNED, gitRowText, reviewModel } from "../review/model";
import { askReview } from "../review/prompt";
import { USAGE_ROW, type ReviewItem } from "../review/screen";
import { REVIEW_OFF_LINE } from "../usage-data/notice";
import type { UsageState } from "../usage-data/start-switch";

import { connectionStringOf } from "./connection-question";
import {
  createPromptFlow,
  resolveFlow,
  terminalAsker,
  type AskContext,
  type Asker,
  type FlowAnswers,
  type FlowQuestion,
} from "./flow";
import type { FlowTerminal } from "./flow/ask";
import type { CancelPlace, PromptFlow, PromptFlowResult } from "./flow/flow";
import { progressLine, sameAnswer } from "./flow/progress";
import type {
  FlowSection,
  FlowValue,
  QuestionOutcome,
  SelectQuestion,
} from "./flow/types";
import {
  askFolderConflict,
  connectionIO,
  type AskedAt,
  type FolderAnswer,
} from "./guided-prompts";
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

/**
 * What the guided setup tells the run's usage data, and reads from it for
 * the review's row. It sends nothing itself.
 *
 * @experimental
 */
export interface GuidedUsage {
  /** Whether usage data is sent for this run, and if not, why not. */
  state(): UsageState;
  /** A section the person finished, with the plan its answers so far make. */
  onSection(section: FlowSection, plan: SetupPlan): void;
  /** The review reached: the sections it shows, each answered by now. */
  onReview(sections: readonly FlowSection[], plan: SetupPlan): void;
  /** The run cancelled, at a question or at the review. */
  onCancel(place: CancelPlace): void;
  /** The review's usage row turned off: nothing more is sent. */
  turnOff(): void;
}

/** @experimental */
export interface GuidedSetupOptions {
  cwd: string;
  /** The folder the command line named; its folder question is asked first. */
  named?: { projectName: string; installInCwd: boolean };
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
  /** Tests the connection, offering through `io` to retry, change it or go back. */
  connect(
    dialect: "postgresql" | "mysql",
    url: string,
    io: ConnectionPromptIO
  ): Promise<ConnectionOutcome>;
  /** A dry run changes nothing, so it never offers to create a database. */
  dryRun: boolean;
  /** The run's usage data: its sections, its cancel and the review's row. */
  usage: GuidedUsage;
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
  | {
      status: "cancelled";
      /** The preset saved before the cancel, which stays saved. */
      savedPreset?: string;
    };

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
  /** The preset saved on the review, if any. */
  private savedPreset: string | undefined;
  /** Set while a review's Change is asked, where Cancel operation keeps the answer. */
  private changing = false;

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
    this.fixed = flowAnswersOf(options.given);
    if (options.named) {
      this.fixed.name = options.named.installInCwd
        ? "."
        : options.named.projectName;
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
      // Each section's answer is sent as it is answered, never held.
      hooks: {
        onSectionAnswered: (section, answers) =>
          options.usage.onSection(
            section,
            resolvePlan(planAnswersOf(answers), this.env)
          ),
        onCancel: place => options.usage.onCancel(place),
      },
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
    if (question.id === "name")
      return this.afterName(question, context, outcome);
    if (question.id === "conn")
      return this.afterConnection(question, context, outcome);
    return outcome;
  };

  /**
   * The folder question after a name: Esc asks the name again as typed;
   * Cancel operation ends the run, or, from the review's Change, keeps the
   * name it had.
   */
  private async afterName(
    question: FlowQuestion,
    context: AskContext,
    answered: Extract<QuestionOutcome, { action: "continue" }>
  ): Promise<QuestionOutcome> {
    let outcome: QuestionOutcome = answered;
    for (;;) {
      if (outcome.action !== "continue") return outcome;
      // The name is before it, so Back is offered.
      const folder = await this.chooseFolder(String(outcome.value), {
        progress: context.progress,
        first: false,
      });
      if (folder === "ok") return outcome;
      if (folder === "interrupt") return { action: "cancel" };
      if (folder === "cancel") {
        return this.changing
          ? { action: "back", value: outcome.value }
          : { action: "cancel" };
      }
      outcome = await this.segment(question, {
        ...context,
        value: outcome.value,
      });
    }
  }

  /**
   * The connection test after a string: on to the next question once it
   * connects; Esc on its choices asks the string again as typed; "Back to
   * the database question" goes there, even when a flag gave the database.
   */
  private async afterConnection(
    question: FlowQuestion,
    context: AskContext,
    answered: Extract<QuestionOutcome, { action: "continue" }>
  ): Promise<QuestionOutcome> {
    let outcome: QuestionOutcome = answered;
    for (;;) {
      if (outcome.action !== "continue") return outcome;
      const tested = await this.testConnection(
        context.answers,
        String(outcome.value),
        context
      );
      if (tested.status === "ok") {
        return { action: "continue", value: tested.url };
      }
      if (tested.status === "cancel") return { action: "cancel" };
      if (tested.status === "back") {
        return this.backFromConnection(outcome.value);
      }
      outcome = await this.segment(question, {
        ...context,
        value: outcome.value,
      });
    }
  }

  private backFromConnection(value: FlowValue): QuestionOutcome {
    this.databaseBackAsked = true;
    // The database question is asked again even when a flag gave it: the
    // run holds this very object of given answers, so taking the database
    // and the string out of it lets its Back stop at the database.
    delete this.fixed.db;
    delete this.fixed.conn;
    return { action: "back", value };
  }

  /**
   * The folder a project name answers, its folder question asked if due,
   * through the flow's prompts: Esc is Back, never cancel.
   */
  private async chooseFolder(
    value: string,
    at: AskedAt
  ): Promise<"ok" | FolderAnswer> {
    const next = folderFor(
      value,
      this.options.cwd,
      this.options.currentFolderName
    );
    if (this.folder?.dir === next.dir) return "ok";
    if (await this.options.isNotEmpty(next.dir)) {
      this.fresh();
      const choice = await askFolderConflict(
        this.segment,
        next.installInCwd ? "the current directory" : `"${next.projectName}"`,
        at
      );
      this.fresh();
      if (choice !== "remove" && choice !== "ignore") return choice;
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

  /**
   * Tests a connection-string answer; the string it connected with, or where
   * to go: Back to the database, the string again (`escaped`), or cancel.
   */
  private async testConnection(
    answers: FlowAnswers,
    value: string,
    at: AskedAt
  ): Promise<
    { status: "ok"; url: string } | { status: "back" | "escaped" | "cancel" }
  > {
    const url = connectionStringOf(value, this.options.databaseUrl);
    const dialect: ServerDialect =
      answers.db === "mysql" ? "mysql" : "postgresql";
    // A string is tested again for another database, even if it is unchanged.
    if (this.tested?.url === url && this.tested.dialect === dialect) {
      return { status: "ok", url };
    }
    this.fresh();
    const { io, escaped } = connectionIO((q, c) => this.segment(q, c), {
      dryRun: this.options.dryRun,
      at: { progress: at.progress, first: false },
    });
    const outcome = await this.options.connect(dialect, url, io);
    this.fresh();
    if (outcome.outcome === "cancel" && escaped()) return { status: "escaped" };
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
    // A folder the command line named is checked before the first question,
    // which has nothing before it to go back to.
    if (this.fixed.name !== undefined) {
      const folder = await this.chooseFolder(String(this.fixed.name), {
        ...this.atOf("name", this.fixed),
        first: true,
      });
      if (folder !== "ok") return this.cancelledResult();
    }
    let result = await this.flow.run({ fixed: this.fixed });
    for (;;) {
      if (result.status === "cancelled") return this.cancelledResult();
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
    // already checked is passed at once. Esc there asks the name again.
    const folder = await this.chooseFolder(
      String(answers.name),
      this.atOf("name", answers)
    );
    if (folder === "back") {
      return { status: "flow", result: await this.askAgain("name", answers) };
    }
    if (folder !== "ok") return this.cancelled();
    // The review never opens on a string that has not connected.
    if (typeof answers.conn === "string") {
      const connected = await this.testConnection(
        answers,
        answers.conn,
        this.atOf("conn", answers)
      );
      if (connected.status !== "ok") {
        return this.afterFailedTest(connected.status, answers);
      }
      answers = { ...answers, conn: connected.url };
      // A flag's string replaced at its test stays replaced after Back.
      if (Object.hasOwn(this.fixed, "conn")) this.fixed.conn = connected.url;
    }
    const plan = resolvePlan(
      { ...planAnswersOf(answers), ...definedOf(this.chosen) },
      this.env
    );
    // Sections left on their defaults (Skip to review) are answered now.
    this.options.usage.onReview(
      [
        ...new Set(
          resolveFlow(this.questions, answers).shown.map(q => q.section)
        ),
      ],
      plan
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
      usage: this.options.usage.state(),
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
        return (await this.save(plan)) === "cancel"
          ? this.cancelled()
          : { status: "again", answers };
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

  /**
   * Saves the preset, saying so above the review, which opens again. One of
   * the same name is replaced only once the person says so; No, the
   * default, goes back to the review with it as it was.
   */
  private async save(plan: SetupPlan): Promise<"cancel" | undefined> {
    const name = presetNameFor((this.folder as FolderChoice).projectName);
    const folder = this.options.settingsFolder;
    if (
      await presetExists(
        name,
        folder === undefined ? {} : { settingsFolder: folder }
      )
    ) {
      const replace = await askReplacePreset(name, this.ask);
      this.fresh();
      if (replace === "cancel") return "cancel";
      if (replace !== "yes") return undefined;
    }
    try {
      // The package manager and git only where the person chose them.
      const chosen = (["packageManager", "git"] as const).filter(
        key => this.chosen[key] !== undefined
      );
      await savePreset(name, plan, {
        chosen,
        ...(this.options.settingsFolder === undefined
          ? {}
          : { settingsFolder: this.options.settingsFolder }),
      });
      this.options.terminal.output.write(
        `${pc.green("◇")} ${presetSavedMessage(name)}\n`
      );
      this.savedPreset = name;
      this.fresh();
    } catch (error) {
      this.message = `The preset could not be saved: ${(error as Error).message}`;
    }
    return undefined;
  }

  /** The usage row's "change": usage data off for the rest of the run, said once. */
  private turnOffUsage(): void {
    this.options.usage.turnOff();
    this.options.terminal.output.write(`${pc.green("◇")} ${REVIEW_OFF_LINE}\n`);
    this.fresh();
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

  /**
   * Where a failed test before the review goes: the database question, the
   * string again (Esc), or the end of the run.
   */
  private async afterFailedTest(
    status: "back" | "escaped" | "cancel",
    answers: FlowAnswers
  ): Promise<Step> {
    if (status === "cancel") return this.cancelled();
    const result =
      status === "back"
        ? await this.backToDatabase(answers)
        : await this.askAgain("conn", answers);
    return { status: "flow", result };
  }

  /** Where a question stands among the shown ones, for a question asked after it. */
  private atOf(id: string, answers: FlowAnswers): AskedAt {
    const { shown } = resolveFlow(this.questions, answers);
    const question = shown.find(candidate => candidate.id === id);
    return {
      progress: question ? progressLine(question, shown) : "",
      first: false,
    };
  }

  /** The flow opened on `id`, asked again even if a flag answered it. */
  private askAgain(
    id: string,
    answers: FlowAnswers
  ): Promise<PromptFlowResult> {
    this.fixed = without(this.fixed, [id]);
    return this.flow.run({
      given: {
        ...chosenAnswers(this.questions, answers, this.fixed),
        [id]: answers[id],
      },
      fixed: this.fixed,
      startAt: id,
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
    if (id === USAGE_ROW) {
      this.turnOffUsage();
      return { status: "again", answers };
    }
    if (id === "packageManager" || id === "git") {
      const detected = await askDetected(id, plan, this.env, this.ask);
      if (detected === "cancel") return this.cancelled();
      Object.assign(this.chosen, detected);
      return { status: "again", answers };
    }
    this.databaseBackAsked = false;
    this.changing = true;
    const changed = await changeAnswer(
      this.questions,
      answers,
      id,
      this.ask
    ).finally(() => {
      this.changing = false;
    });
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
    this.flow.cancel({ at: "review" });
    return { status: "end", result: this.cancelledResult() };
  }

  private cancelledResult(): GuidedSetupResult {
    return this.savedPreset === undefined
      ? { status: "cancelled" }
      : { status: "cancelled", savedPreset: this.savedPreset };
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
  const named = options.named;
  const env = await options.environmentFor(
    named === undefined || named.installInCwd
      ? options.cwd
      : path.join(options.cwd, named.projectName),
    false
  );
  return new GuidedSession(options, env).run();
}

/** The values that are set, so a spread never clears an answer. */
function definedOf<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

/** The package manager question: each one, the launcher's named. */
function packageManagerQuestion(
  plan: SetupPlan,
  env: PlanEnvironment
): SelectQuestion {
  return {
    id: "packageManager",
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
  };
}

/**
 * The git question. A repository is offered only where one can be made: git
 * installed, and no repository around the folder already.
 */
function gitQuestion(plan: SetupPlan, env: PlanEnvironment): SelectQuestion {
  const canMake = env.gitAvailable && !env.insideGitRepository;
  return {
    id: "git",
    section: "Project",
    kind: "select",
    title: "Git repository",
    default: plan.git && canMake ? "yes" : "no",
    options: [
      ...(canMake ? [{ value: "yes", label: GIT_PLANNED }] : []),
      { value: "no", label: gitRowText(false, env) },
    ],
  };
}

/**
 * Whether to replace the preset of the same name: No, back to the review,
 * is first and pre-selected, so a stray Enter replaces nothing. Esc is No.
 */
async function askReplacePreset(
  name: string,
  ask: Asker
): Promise<"yes" | "no" | "cancel"> {
  const outcome = await ask(
    {
      id: "replacePreset",
      section: "Project",
      kind: "select",
      title: `A preset named "${name}" already exists. Replace it?`,
      default: "no",
      options: [
        { value: "no", label: "No, go back to the review" },
        { value: "yes", label: "Yes, replace it" },
      ],
    },
    {
      progress: "REVIEW",
      first: false,
      skippable: false,
      before: [],
      answers: {},
      value: "no",
    }
  );
  if (outcome.action === "cancel") return "cancel";
  if (outcome.action === "back") return "no";
  return outcome.value === "yes" ? "yes" : "no";
}

/** The package manager or git, asked as a one-question select from the review. */
async function askDetected(
  id: "packageManager" | "git",
  plan: SetupPlan,
  env: PlanEnvironment,
  ask: Asker
): Promise<{ packageManager?: PackageManager; git?: boolean } | "cancel"> {
  const question =
    id === "git" ? gitQuestion(plan, env) : packageManagerQuestion(plan, env);
  const outcome = await ask(question, {
    progress: "DETECTED",
    first: false,
    before: [],
    answers: {},
    value: String(question.default),
  });
  if (outcome.action === "cancel") return "cancel";
  if (outcome.action === "back") return {};
  return id === "git"
    ? { git: outcome.value === "yes" }
    : { packageManager: outcome.value as PackageManager };
}
