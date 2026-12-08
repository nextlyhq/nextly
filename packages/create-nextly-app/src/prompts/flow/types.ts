/**
 * The questions the guided setup asks, as the prompt flow sees them. The flow
 * knows nothing about what a question means: it shows each one in its
 * section, starts it on its default, and hands the answers back. The real
 * questions are declared elsewhere and passed in.
 */

/** The four sections, in the order they are asked. */
export const FLOW_SECTIONS = [
  "Project",
  "Hosting and data",
  "Features",
  "Coding tools",
] as const;

export type FlowSection = (typeof FLOW_SECTIONS)[number];

/** One answer: a choice, several choices, or typed text. */
export type FlowValue = string | readonly string[];

/** The answers so far, by question id. */
export type FlowAnswers = Readonly<Record<string, FlowValue>>;

export interface FlowOption {
  value: string;
  label: string;
  /** Shown dimmed after the label. */
  hint?: string;
}

/** Something that may depend on the answers given before it. */
export type FromAnswers<T> = T | ((answers: FlowAnswers) => T);

interface QuestionBase<V extends FlowValue> {
  id: string;
  section: FlowSection;
  /** The question as shown, and in its answered line. */
  title: FromAnswers<string>;
  /** The pre-selected answer: Enter takes it. */
  default: FromAnswers<V>;
  /** Asked only when this says so; skipped questions get no answer. */
  when?: (answers: FlowAnswers) => boolean;
  /** How the answer reads in its answered line; the option labels by default. */
  answerText?: (value: V, answers: FlowAnswers) => string;
  /**
   * A line that says why the answer starts where it does, or what follows
   * from it: under the question, or under a typed answer. Nothing when it
   * returns nothing.
   */
  note?: FromAnswers<string | undefined>;
}

export interface SelectQuestion extends QuestionBase<string> {
  kind: "select";
  options: readonly FlowOption[];
}

export interface MultiSelectQuestion extends QuestionBase<readonly string[]> {
  kind: "multiselect";
  options: readonly FlowOption[];
  /**
   * A list too long to read through: typing narrows it to the options whose
   * label, hint or value hold what was typed. Only such a list can lock
   * options on, since only its prompt keeps them ticked.
   */
  filterable?: {
    /** Options that stay ticked whatever is pressed. */
    locked?: readonly string[];
    /** At least this many ticked before the answer is given, or why not. */
    atLeast?: { count: number; message: string };
  };
}

export interface TextQuestion extends QuestionBase<string> {
  kind: "text";
  /** A message when the text can't be used; nothing when it can. */
  validate?: (value: string, answers: FlowAnswers) => string | undefined;
  /**
   * The text as shown while it is typed, for an answer that may hold a
   * secret. It must keep the text's length, so the cursor stays where the
   * person is typing.
   */
  mask?: (value: string) => string;
}

export type FlowQuestion = SelectQuestion | MultiSelectQuestion | TextQuestion;

/** What the person did at one question. */
export type QuestionOutcome =
  | { action: "continue"; value: FlowValue }
  | { action: "back"; value: FlowValue }
  | { action: "skip"; value: FlowValue }
  | { action: "cancel" };
