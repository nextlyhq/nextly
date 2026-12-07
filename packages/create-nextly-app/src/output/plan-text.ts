/**
 * The setup plan as text, one answer a line under the flag's own name, for
 * a dry run's screen; and the answers this release can't create yet.
 *
 * @experimental
 */
import { PLAN_ANSWER_ORDER, type PlanAnswers, type SetupPlan } from "../plan";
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
 * storage and a git repository asked for with `--git` are not set up at
 * creation yet. A repository the plan only defaults to is not named: no
 * release has made one, and none was asked for.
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
  const left: string[] = [];
  if (plan.start !== "plugin") {
    if (plan.start !== "website" && plan.features.length > 0) {
      left.push(`features ${plan.features.join(", ")}`);
    }
    if (plan.languages.length > 1) {
      left.push(`languages ${plan.languages.slice(1).join(", ")}`);
    }
    if (plan.images !== "local" && plan.images !== "later") {
      left.push(`images on ${plan.images}`);
    }
  }
  if (given.git === true) left.push("a git repository");
  if (left.length > 0) {
    gaps.push(
      problem(
        "not-set-up-yet",
        `This release doesn't set up ${left.join("; ")} when it creates the project; add them once it is made.`
      )
    );
  }
  return gaps;
}
