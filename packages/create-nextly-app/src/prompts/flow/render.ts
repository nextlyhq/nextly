/**
 * What the flow draws, as plain functions of the question and its state, so
 * the screens can be checked without a terminal. The shapes are the guided
 * setup's agreed terminal design:
 *
 *   FEATURES · 3/4
 *   ◆ Which features do you want?
 *     [x] Blog  posts, categories and tags
 *     [ ] Forms
 *   enter Continue · shift+tab Back · tab Skip to review
 *
 * and, once answered, one line: "◇ Database · SQLite".
 */
import pc from "picocolors";

import { BACK_ON_FIRST_QUESTION, FLOW_KEYS } from "./keys";
import { fromAnswers } from "./progress";
import type { FlowAnswers, FlowOption, FlowQuestion, FlowValue } from "./types";

export const SYMBOL_ACTIVE = "◆";
export const SYMBOL_ANSWERED = "◇";
export const SYMBOL_CANCELLED = "■";

/** The state of the question being asked. */
export interface FrameState {
  /** The answer as it stands (for a list, the choice under the cursor). */
  value: FlowValue;
  /** For a tick list, the option under the cursor. */
  cursor?: number;
  /** For text, what has been typed so far. */
  userInput?: string;
  /** For text, where the cursor is in it; the end by default. */
  cursorAt?: number;
  /** A message when the answer can't be used yet. */
  error?: string;
}

export function titleOf(question: FlowQuestion, answers: FlowAnswers): string {
  return fromAnswers(question.title, answers);
}

function labelOf(options: readonly FlowOption[], value: string): string {
  return options.find(option => option.value === value)?.label ?? value;
}

/** How an answer reads in its answered line and in the review. */
export function answerText(
  question: FlowQuestion,
  value: FlowValue,
  answers: FlowAnswers
): string {
  switch (question.kind) {
    case "select":
      return question.answerText
        ? question.answerText(value as string, answers)
        : labelOf(question.options, value as string);
    case "multiselect": {
      const values = value as readonly string[];
      if (question.answerText) return question.answerText(values, answers);
      return values.length === 0
        ? "None"
        : values.map(v => labelOf(question.options, v)).join(", ");
    }
    case "text":
      return question.answerText
        ? question.answerText(value as string, answers)
        : (value as string);
  }
}

/** Cuts text to a width, ending it with "…" when it was cut. */
function fit(text: string, width: number): string {
  if (text.length <= width) return text;
  return width <= 1 ? "…" : `${text.slice(0, width - 1)}…`;
}

/**
 * The kept line for an answered question: "◇ Database · SQLite". Given a
 * width, the line is cut to it (the answer first, then the question), so it
 * always takes one row and Back can clear it whole.
 */
export function answeredLine(
  question: FlowQuestion,
  value: FlowValue,
  answers: FlowAnswers,
  width?: number
): string {
  let title = titleOf(question, answers);
  let answer = answerText(question, value, answers);
  if (width !== undefined) {
    // "◇ " before the question and " · " between it and the answer.
    const room = width - 5;
    if (title.length + answer.length > room) {
      answer = fit(answer, Math.max(1, room - title.length));
      title = fit(title, Math.max(1, room - answer.length));
    }
  }
  return `${pc.green(SYMBOL_ANSWERED)} ${pc.dim(title)} · ${answer}`;
}

/** The actions named under each question; Back is left off the first. */
export function actionsLine(first: boolean): string {
  const actions = [`${FLOW_KEYS.continue.label} Continue`];
  if (!first || BACK_ON_FIRST_QUESTION) {
    actions.push(`${FLOW_KEYS.back.label} Back`);
  }
  actions.push(`${FLOW_KEYS.skip.label} Skip to review`);
  return pc.dim(actions.join(" · "));
}

function optionLine(option: FlowOption, mark: string, active: boolean): string {
  const label = active ? pc.cyan(option.label) : option.label;
  const hint = option.hint ? `  ${pc.dim(option.hint)}` : "";
  return `${active ? pc.cyan("›") : " "} ${mark} ${label}${hint}`;
}

/** The whole frame of the question being asked. */
export function questionFrame(
  question: FlowQuestion,
  context: {
    progress: string;
    first: boolean;
    answers: FlowAnswers;
    state: FrameState;
  }
): string {
  const { progress, first, answers, state } = context;
  const lines = [
    pc.dim(progress),
    `${pc.cyan(SYMBOL_ACTIVE)} ${titleOf(question, answers)}`,
  ];
  switch (question.kind) {
    case "select":
      for (const option of question.options) {
        const on = option.value === state.value;
        lines.push(optionLine(option, on ? pc.green("●") : pc.dim("○"), on));
      }
      break;
    case "multiselect": {
      const ticked = state.value as readonly string[];
      question.options.forEach((option, index) => {
        const on = ticked.includes(option.value);
        lines.push(
          optionLine(
            option,
            on ? pc.green("[x]") : "[ ]",
            index === state.cursor
          )
        );
      });
      break;
    }
    case "text": {
      const text = state.userInput ?? (state.value as string);
      const at = Math.min(state.cursorAt ?? text.length, text.length);
      lines.push(
        `  ${text.slice(0, at)}${pc.inverse(text[at] ?? " ")}${text.slice(at + 1)}`
      );
      break;
    }
  }
  if (state.error) lines.push(`  ${pc.yellow(`▲ ${state.error}`)}`);
  lines.push(actionsLine(first));
  return lines.join("\n");
}
