/**
 * "Change" on the review: the question asked again with its answer filled
 * in, then every question that now depends on it, then back to the review.
 * A question depends on a changed answer when that answer resets it (the
 * start resets the features; where the site runs resets the database and
 * images; the database resets the connection string), or when the change
 * shows it where it was not shown before (Website after Plugin brings back
 * the site's questions). Each is asked on its new default.
 *
 * Esc goes back one question, and from the first returns to the review with
 * nothing changed; Tab (Skip to review) keeps what is there, the rest on
 * their defaults; Ctrl+C cancels the run.
 *
 * @experimental
 */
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

/** The answers each answer resets when it changes, as the plan's rules have it. */
const RESETS: Readonly<Record<string, readonly string[]>> = {
  start: ["features"],
  host: ["db", "images"],
  db: ["conn"],
};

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

/** Keeps an answer and, when it changed, clears what it resets. */
function keep(state: ChangeState, id: string, value: FlowValue): void {
  const previous = state.current[id];
  state.current[id] = value;
  if (sameAnswer(value, previous)) return;
  for (const dependent of RESETS[id] ?? []) {
    delete state.current[dependent];
    state.reset.add(dependent);
  }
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
