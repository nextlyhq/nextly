/**
 * What the review screen shows, as plain data: every answer by section, the
 * email row for later in the admin, what was detected on this machine, the
 * usage-data row and the warnings. The screen draws it; nothing here reads
 * the terminal or the machine.
 *
 * @experimental
 */
import type { PlanEnvironment, SetupPlan } from "../plan/values";
import type { FlowAnswers, FlowQuestion } from "../prompts/flow";
import { answerText, titleOf } from "../prompts/flow/render";
import type { UsageState } from "../usage-data/start-switch";

export interface ReviewRow {
  /** The question it answers, or what was detected. */
  id: string;
  label: string;
  value: string;
  /** Whether "Change" is offered on it. */
  changeable: boolean;
}

export interface ReviewSection {
  title: string;
  rows: ReviewRow[];
}

/** @experimental */
export interface ReviewModel {
  sections: ReviewSection[];
  /**
   * Whether usage data is sent for this run, and if not, why not. Its row
   * offers "change" only while it is on: that turns it off.
   */
  usage: UsageState;
  /** One line each, for the combinations that will break. */
  warnings: string[];
}

/** The git row's words for a plan that wants a repository. */
export const GIT_PLANNED = "Yes (set up in a later release)";

/**
 * How the git row reads: what the plan holds, and why not when it doesn't.
 * This release makes no repository, so a "yes" says it comes later, as the
 * run's own notice does.
 */
export function gitRowText(git: boolean, env: PlanEnvironment): string {
  if (git) return GIT_PLANNED;
  if (env.insideGitRepository) {
    return "No: this folder is already in a git repository";
  }
  if (!env.gitAvailable) return "No: git is not installed";
  return "No";
}

/**
 * The review for the questions this run showed, their answers, and the plan
 * they make. Email is set up later in the admin, so a site (not a Plugin)
 * gets that row; the package manager and git come from the plan, where the
 * machine decided them unless the person changed them.
 *
 * @experimental
 */
export function reviewModel(input: {
  shown: readonly FlowQuestion[];
  answers: FlowAnswers;
  plan: SetupPlan;
  env: PlanEnvironment;
  usage: UsageState;
  warnings: readonly string[];
}): ReviewModel {
  const { shown, answers, plan, env } = input;
  const sections: ReviewSection[] = [];
  for (const question of shown) {
    const row: ReviewRow = {
      id: question.id,
      label: titleOf(question, answers),
      value: answerText(question, answers[question.id] ?? "", answers),
      changeable: true,
    };
    const last = sections.at(-1);
    if (last?.title === question.section) last.rows.push(row);
    else sections.push({ title: question.section, rows: [row] });
  }
  if (plan.start !== "plugin") {
    sections.push({
      title: "Later, in the admin",
      rows: [
        {
          id: "email",
          label: "Email",
          value: "Settings → Email, with a test send",
          changeable: false,
        },
      ],
    });
  }
  sections.push({
    title: "Detected",
    rows: [
      {
        id: "packageManager",
        label: "Package manager",
        value: plan.packageManager,
        changeable: true,
      },
      {
        id: "git",
        label: "Git repository",
        value: gitRowText(plan.git, env),
        changeable: true,
      },
    ],
  });
  return {
    sections,
    usage: input.usage,
    warnings: [...input.warnings],
  };
}
