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

/** The kept line for an answered question: "◇ Database · SQLite". */
export function answeredLine(
  question: FlowQuestion,
  value: FlowValue,
  answers: FlowAnswers
): string {
  return `${pc.green(SYMBOL_ANSWERED)} ${pc.dim(titleOf(question, answers))} · ${answerText(question, value, answers)}`;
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
    case "text":
      lines.push(
        `  ${state.userInput ?? (state.value as string)}${pc.inverse(" ")}`
      );
      break;
  }
  if (state.error) lines.push(`  ${pc.yellow(`▲ ${state.error}`)}`);
  lines.push(actionsLine(first));
  return lines.join("\n");
}
