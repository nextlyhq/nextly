/**
 * What the flow draws, as plain functions of the question and its state, so
 * the screens can be checked without a terminal. The shapes are the guided
 * setup's agreed terminal design:
 *
 *   FEATURES · 3/4
 *   ◆ Which features do you want?
 *     [x] Blog  posts, categories and tags
 *     [ ] Forms
 *   enter Continue · esc Back · tab Skip to review
 *
 * and, once answered, one line: "◇ Database · SQLite".
 */
import pc from "picocolors";

import { BACK_ON_FIRST_QUESTION, FLOW_KEYS } from "./keys";
import { fromAnswers } from "./progress";
import type { FlowAnswers, FlowOption, FlowQuestion, FlowValue } from "./types";

const SYMBOL_ACTIVE = "◆";
const SYMBOL_ANSWERED = "◇";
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
  /** For a filterable tick list, what has been typed to narrow it. */
  filter?: string;
  /** For a filterable tick list, the options the filter leaves, in order. */
  visible?: readonly FlowOption[];
}

/** How many options of a filterable list are drawn at once. */
const FILTER_WINDOW = 8;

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

/**
 * The actions named under each question; Back is left off the first, and
 * Skip to review off a question that is not one of the list's own.
 */
function actionsLine(first: boolean, skippable: boolean): string {
  const actions = [`${FLOW_KEYS.continue.label} Continue`];
  if (!first || BACK_ON_FIRST_QUESTION) {
    actions.push(`${FLOW_KEYS.back.label} Back`);
  }
  if (skippable) actions.push(`${FLOW_KEYS.skip.label} Skip to review`);
  return pc.dim(actions.join(" · "));
}

function optionLine(option: FlowOption, mark: string, active: boolean): string {
  const label = active ? pc.cyan(option.label) : option.label;
  const hint = option.hint ? `  ${pc.dim(option.hint)}` : "";
  return `${active ? pc.cyan("›") : " "} ${mark} ${label}${hint}`;
}

/**
 * A filterable tick list: what was typed, a window of the options it
 * leaves around the cursor, what is ticked, and how to use it.
 */
function filterLines(
  options: readonly FlowOption[],
  ticked: readonly string[],
  state: FrameState
): string[] {
  const filter = state.filter ?? "";
  const visible = state.visible ?? options;
  const cursor = state.cursor ?? 0;
  const lines = [
    filter
      ? `  Filter: ${filter}${pc.inverse(" ")}`
      : `  ${pc.dim("Filter: type a language's name or code")}`,
  ];
  if (visible.length === 0) {
    lines.push(`  ${pc.dim(`Nothing matches "${filter}".`)}`);
  }
  const start = Math.min(
    Math.max(0, cursor - Math.floor(FILTER_WINDOW / 2)),
    Math.max(0, visible.length - FILTER_WINDOW)
  );
  visible.slice(start, start + FILTER_WINDOW).forEach((option, offset) => {
    const on = ticked.includes(option.value);
    lines.push(
      optionLine(
        option,
        on ? pc.green("[x]") : "[ ]",
        start + offset === cursor
      )
    );
  });
  const below = visible.length - (start + FILTER_WINDOW);
  if (below > 0) lines.push(`  ${pc.dim(`↓ ${below} more`)}`);
  // In the order they were ticked, as the answer keeps them.
  const names = ticked.map(value => labelOf(options, value));
  lines.push(
    `  ${pc.dim(`Ticked: ${names.length > 0 ? names.join(", ") : "none"}`)}`
  );
  lines.push(
    pc.dim("type to filter · enter ticks the match · space ticks or unticks")
  );
  return lines;
}

/** The whole frame of the question being asked. */
export function questionFrame(
  question: FlowQuestion,
  context: {
    progress: string;
    first: boolean;
    /** Whether Skip to review is offered; it is unless said otherwise. */
    skippable?: boolean;
    answers: FlowAnswers;
    state: FrameState;
  }
): string {
  const { progress, first, answers, state } = context;
  const note = question.note ? fromAnswers(question.note, answers) : undefined;
  const noteLines = note ? [`  ${pc.dim(note)}`] : [];
  const body = answerLines(question, state);
  // A typed answer's note reads under it; any other question's under its title.
  const lines = [
    pc.dim(progress),
    `${pc.cyan(SYMBOL_ACTIVE)} ${titleOf(question, answers)}`,
    ...(question.kind === "text"
      ? [...body, ...noteLines]
      : [...noteLines, ...body]),
  ];
  if (state.error) lines.push(`  ${pc.yellow(`▲ ${state.error}`)}`);
  lines.push(actionsLine(first, context.skippable !== false));
  return lines.join("\n");
}

/** The answer being given: the options with their marks, or the typed text. */
function answerLines(question: FlowQuestion, state: FrameState): string[] {
  switch (question.kind) {
    case "select":
      return question.options.map(option => {
        const on = option.value === state.value;
        return optionLine(option, on ? pc.green("●") : pc.dim("○"), on);
      });
    case "multiselect": {
      const ticked = state.value as readonly string[];
      if (question.filterable) {
        return filterLines(question.options, ticked, state);
      }
      return question.options.map((option, index) =>
        optionLine(
          option,
          ticked.includes(option.value) ? pc.green("[x]") : "[ ]",
          index === state.cursor
        )
      );
    }
    case "text": {
      const typed = state.userInput ?? (state.value as string);
      // Masked as typed, at the same length, so the cursor stays in place.
      const text = question.mask ? question.mask(typed) : typed;
      const at = Math.min(state.cursorAt ?? text.length, text.length);
      return [
        `  ${text.slice(0, at)}${pc.inverse(text[at] ?? " ")}${text.slice(at + 1)}`,
      ];
    }
  }
}
