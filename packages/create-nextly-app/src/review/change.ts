/**
 * "Change" on the review: the question asked again with its answer filled
 * in, then every question that now depends on it, then back to the review.
 * A question depends on a changed answer when the plan's rules reset it
 * (the start resets the features; where the site runs resets the database
 * and images; a new database drops the connection string), or when the
 * change shows it where it was not shown before (Website after Plugin brings back
 * the site's questions). Each is asked on its new default.
 *
 * Esc goes back one question, and from the first returns to the review with
 * nothing changed; Tab (Skip to review) keeps what is there, the rest on
 * their defaults; Ctrl+C cancels the run.
 *
 * @experimental
 */
import { changeAnswer as changePlanAnswer } from "../plan/change";
import { PLAN_ANSWER_ORDER, type PlanAnswers } from "../plan/values";
import type { AskContext, Asker } from "../prompts/flow";
import {
  progressLine,
  resolveFlow,
  sameAnswer,
} from "../prompts/flow/progress";
import type {
  FlowAnswers,
  FlowQuestion,
  FlowValue,
  QuestionOutcome,
} from "../prompts/flow/types";
import { planAnswersOf } from "../prompts/questions";

/** @experimental */
export type ChangeResult =
  | {
      status: "changed";
      /** Every shown question's answer after the change. */
      answers: Record<string, FlowValue>;
      /** The questions asked, or reset to a new default, by the change. */
      touched: string[];
    }
  | { status: "kept" }
  | { status: "cancel" };

/** The state of one change: the answers so far, and what it reset. */
interface ChangeState {
  questions: readonly FlowQuestion[];
  current: Record<string, FlowValue>;
  reset: Set<string>;
  /** The questions shown before the change, so a newly shown one is asked. */
  shownBefore: ReadonlySet<string>;
}

/**
 * The answers a new answer to `id` puts back on their defaults, given the
 * answers before it. Which those are is the plan's own rule (`changeAnswer`
 * in the plan): where the site runs resets the database and images, the
 * start resets the features, and the connection string goes whenever the
 * database it was typed for is no longer the one the answers make, a reset
 * included. The questions' Back and the review's Change both read it.
 *
 * @experimental
 */
export function resetsOf(
  answers: FlowAnswers,
  id: string,
  value: FlowValue
): string[] {
  if (sameAnswer(value, answers[id]) || !isPlanAnswer(id)) return [];
  const conn = answers.conn;
  const draft = {
    answers: planAnswersOf(answers),
    ...(typeof conn === "string" ? { connectionString: conn } : {}),
  };
  const next = changePlanAnswer(draft, id, value as PlanAnswers[typeof id]);
  const dropped = Object.keys(draft.answers).filter(
    key => !Object.hasOwn(next.answers, key)
  );
  if (
    draft.connectionString !== undefined &&
    next.connectionString === undefined
  ) {
    dropped.push("conn");
  }
  return dropped;
}

/** Keeps an answer, clearing what it resets. */
function keep(state: ChangeState, id: string, value: FlowValue): void {
  for (const key of resetsOf(state.current, id, value)) {
    delete state.current[key];
    state.reset.add(key);
  }
  state.current[id] = value;
}

function isPlanAnswer(id: string): id is keyof PlanAnswers {
  return (PLAN_ANSWER_ORDER as readonly string[]).includes(id);
}

/**
 * The questions to ask after `id`: those it reset or newly shows, in the
 * order they are asked, leaving out any already asked.
 */
function followUps(
  state: ChangeState,
  id: string,
  asked: readonly string[]
): string[] {
  const shown = resolveFlow(state.questions, state.current).shown;
  const from = shown.findIndex(question => question.id === id);
  return shown
    .slice(from + 1)
    .map(question => question.id)
    .filter(next => state.reset.has(next) || !state.shownBefore.has(next))
    .filter(next => !asked.includes(next));
}

/** Asks one question of the change, on its answer as it now stands. */
function askOne(
  state: ChangeState,
  id: string,
  before: string[],
  ask: Asker
): Promise<QuestionOutcome> | undefined {
  const { shown, answers } = resolveFlow(state.questions, state.current);
  const question = shown.find(candidate => candidate.id === id);
  if (!question) return undefined;
  const context: AskContext = {
    progress: progressLine(question, shown),
    first: false,
    // The questions this change asked before it keep their lines.
    before,
    answers,
    value: answers[question.id],
  };
  return ask(question, context);
}

/**
 * Changes the answer to `id`, asking it and its dependents with `ask`.
 *
 * @experimental
 */
export async function changeAnswer(
  questions: readonly FlowQuestion[],
  answers: FlowAnswers,
  id: string,
  ask: Asker
): Promise<ChangeResult> {
  const before = resolveFlow(questions, answers);
  const state: ChangeState = {
    questions,
    current: { ...before.answers },
    reset: new Set(),
    shownBefore: new Set(before.shown.map(question => question.id)),
  };
  let sequence = [id];
  let position = 0;
  const done = (): ChangeResult => ({
    status: "changed",
    answers: resolveFlow(questions, state.current).answers,
    touched: [...new Set([...sequence.slice(0, position + 1), ...state.reset])],
  });

  while (position < sequence.length) {
    const current = sequence[position];
    const outcome = await askOne(
      state,
      current,
      sequence.slice(0, position),
      ask
    );
    if (outcome === undefined) {
      position += 1;
      continue;
    }
    if (outcome.action === "cancel") return { status: "cancel" };
    if (outcome.action === "back") {
      if (position === 0) return { status: "kept" };
      position -= 1;
      continue;
    }
    keep(state, current, outcome.value);
    if (outcome.action === "skip") return done();
    const asked = sequence.slice(0, position + 1);
    sequence = [...asked, ...followUps(state, current, asked)];
    position += 1;
  }
  return done();
}
