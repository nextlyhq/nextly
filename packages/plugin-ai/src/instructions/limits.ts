/**
 * How long the owner's instructions may be, and how their length is counted.
 * The server refuses what is longer; a screen counting as the owner types
 * reads the same numbers and the same count, so the two never disagree.
 */

/** The most characters the brand voice, or one instruction, may hold. */
export const AI_INSTRUCTION_MAX_LENGTH = 2_000;

/** The most characters one protected term may hold. */
export const AI_PROTECTED_TERM_MAX_LENGTH = 100;

/** The most characters the protected terms may hold together. */
export const AI_PROTECTED_TERMS_MAX_LENGTH = 2_000;

/**
 * The most characters the owner's instructions may come to in one run's
 * request, all parts together. The brand voice and the terms take at most
 * 4,000 of it; the rest bounds the collection's and the fields' instructions
 * a task reading many fields would otherwise carry, 2,000 each.
 */
export const AI_INSTRUCTIONS_PER_RUN_MAX_LENGTH = 16_000;

/**
 * A text's length as the limits count it: in Unicode code points. An emoji
 * or another character outside the Basic Multilingual Plane counts as one,
 * not as the two UTF-16 units JavaScript's `length` gives; a joined emoji
 * counts each of its parts and joiners, as `👨‍👩‍👧‍👦` counts seven.
 */
export function characterCount(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** `n` as the messages write it: `2,000`. */
export function grouped(n: number): string {
  return n.toLocaleString("en-US");
}
