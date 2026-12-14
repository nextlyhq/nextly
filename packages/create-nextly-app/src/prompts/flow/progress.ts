import {
  FLOW_SECTIONS,
  type FlowAnswers,
  type FlowQuestion,
  type FlowSection,
  type FlowValue,
  type FromAnswers,
} from "./types";

export function fromAnswers<T>(value: FromAnswers<T>, answers: FlowAnswers): T {
  return typeof value === "function"
    ? (value as (answers: FlowAnswers) => T)(answers)
    : value;
}

/**
 * The questions this run shows, in order, each with its answer: the one the
 * person gave, or else its default. Each question's `when` and default see
 * only the answers before it, so a later answer never changes whether an
 * earlier question shows. A question that is not shown has no answer.
 */
export function resolveFlow(
  questions: readonly FlowQuestion[],
  given: FlowAnswers
): {
  shown: FlowQuestion[];
  answers: Record<string, FlowValue>;
  defaults: Record<string, FlowValue>;
} {
  const shown: FlowQuestion[] = [];
  const answers: Record<string, FlowValue> = {};
  const defaults: Record<string, FlowValue> = {};
  for (const question of questions) {
    if (question.when && !question.when(answers)) continue;
    shown.push(question);
    defaults[question.id] = fromAnswers<FlowValue>(question.default, answers);
    answers[question.id] = given[question.id] ?? defaults[question.id];
  }
  return { shown, answers, defaults };
}

/** Whether two answers are the same: the same text, or the same choices in order. */
export function sameAnswer(
  a: FlowValue | undefined,
  b: FlowValue | undefined
): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * The first shown typed answer that can't be used, with the reason, so the
 * review never opens on one.
 */
export function firstUnusable(
  shown: readonly FlowQuestion[],
  answers: FlowAnswers
): { index: number; error: string } | undefined {
  for (const [index, question] of shown.entries()) {
    if (question.kind !== "text" || !question.validate) continue;
    const error = question.validate(
      (answers[question.id] as string) ?? "",
      answers
    );
    if (error) return { index, error };
  }
  return undefined;
}

/** The sections that have at least one shown question, in asking order. */
function shownSections(shown: readonly FlowQuestion[]): FlowSection[] {
  return FLOW_SECTIONS.filter(section =>
    shown.some(question => question.section === section)
  );
}

/**
 * The line above each question: its section and that section's place among
 * the sections this run shows, as "FEATURES · 3/4".
 */
export function progressLine(
  question: FlowQuestion,
  shown: readonly FlowQuestion[]
): string {
  const sections = shownSections(shown);
  const place = sections.indexOf(question.section) + 1;
  return `${question.section.toUpperCase()} · ${place}/${sections.length}`;
}
