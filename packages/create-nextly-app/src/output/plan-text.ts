/**
 * The setup plan as text, one answer a line under the flag's own name, for
 * a dry run's screen; and the answers this release can't create yet.
 *
 * @experimental
 */
import {
  CODING_TOOLS,
  PLAN_ANSWER_ORDER,
  type PlanAnswers,
  type SetupPlan,
} from "../plan";
import { FLAG_OF } from "../plan/from-flags";

import { problem, type Problem } from "./run";

/** One line per answer the plan holds, in the questions' order. */
export function planLines(plan: SetupPlan): string[] {
  const values = new Map<string, unknown>(Object.entries(plan));
  return PLAN_ANSWER_ORDER.filter(key => values.has(key)).map(key => {
    const value = values.get(key);
    const text = Array.isArray(value)
      ? value.length > 0
        ? value.join(", ")
        : "none"
      : typeof value === "boolean"
        ? value
          ? "yes"
          : "no"
        : String(value);
    return `${FLAG_OF[key].slice(2)}: ${text}`;
  });
}

/**
 * What a real run of this release makes differently from the plan, said so
 * nothing is changed without a word. There is no Website start yet, so a
 * Website plan is made as a Blank project; features, other languages, image
 * storage, and a git repository or permission rules asked for by flag, are
 * not set up at creation yet; the skills go to every coding tool, and a
 * Plugin gets none. A default the plan only fills in is not named: nothing
 * was asked for.
 */
export function notYetCreated(plan: SetupPlan, given: PlanAnswers): Problem[] {
  const gaps: Problem[] = [];
  if (plan.start === "website") {
    gaps.push(
      problem(
        "website-start-later",
        "The Website start comes in a later release, and becomes what --yes makes then; for now this makes a Blank project."
      )
    );
  }
  const left = [...siteAnswersLeft(plan), ...askedAnswersLeft(plan, given)];
  if (left.length > 0) {
    gaps.push(
      problem(
        "not-set-up-yet",
        `This release doesn't set up ${left.join("; ")} when it creates the project; add them once it is made.`
      )
    );
  }
  // The skills are written for every coding tool, whichever were chosen.
  const someTools =
    plan.start !== "plugin" &&
    plan.agents.length > 0 &&
    plan.agents.length < CODING_TOOLS.length;
  if (someTools) {
    gaps.push(
      problem(
        "skills-for-every-tool",
        `This release adds the coding agents' skills for every coding tool (.agents/skills and .claude/skills), not only ${plan.agents.join(", ")}.`
      )
    );
  }
  // A Plugin gets no skills, so coding tools chosen for one get nothing.
  if (plan.start === "plugin" && (given.agents ?? []).length > 0) {
    gaps.push(
      problem(
        "plugin-skills-later",
        `This release adds the coding agents' skills to a site only, not to a Plugin project, so nothing is set up for ${plan.agents.join(", ")}.`
      )
    );
  }
  return gaps;
}

/** A site's answers this release doesn't set up: its features, languages and images. */
function siteAnswersLeft(plan: SetupPlan): string[] {
  if (plan.start === "plugin") return [];
  const left: string[] = [];
  // A Website's own features are named by its own line.
  if (plan.start !== "website" && plan.features.length > 0) {
    left.push(`features ${plan.features.join(", ")}`);
  }
  if (plan.languages.length > 1) {
    left.push(`languages ${plan.languages.slice(1).join(", ")}`);
  }
  if (plan.images !== "local" && plan.images !== "later") {
    left.push(`images on ${plan.images}`);
  }
  return left;
}

/** What a flag asked for that no release sets up yet. */
function askedAnswersLeft(plan: SetupPlan, given: PlanAnswers): string[] {
  const left: string[] = [];
  if (given.git === true) left.push("a git repository");
  if (given.agentRules === "yes" && plan.agents.length > 0) {
    left.push("the coding tools' permission rules");
  }
  return left;
}
