/**
 * What the start-up checks of a declaration share: the shape of a check, how
 * a refusal quotes a value, and which words a command may be made of.
 *
 * @module operations/declaration-words
 */
import type { OperationDefinition, OperationSource } from "./definition";

/** One command word: lower case, hyphens inside a word. */
export const WORD_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * One word of an old name, which may also hold the colons today's commands
 * were named with (`migrate:status`, `db:sync`), so those names keep working.
 */
export const OLD_WORD_PATTERN = /^[a-z][a-z0-9]*(?:[-:][a-z0-9]+)*$/;

/** One rule a declaration must keep, answering the clauses it breaks. */
export type DefinitionCheck = (
  op: OperationDefinition,
  contributor: OperationSource
) => string[];

export function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * `value` as a refusal quotes it. Never throws: a value JSON can't write (a
 * bigint, a circular object) is described instead.
 */
export function quoted(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/** Whether `words` is a non-empty list of words that `pattern` accepts. */
export function areWords(words: unknown, pattern: RegExp): words is string[] {
  return (
    Array.isArray(words) &&
    words.length > 0 &&
    words.every(word => typeof word === "string" && pattern.test(word))
  );
}

export function commandProblems(
  words: unknown,
  what: "command" | "old name"
): string[] {
  if (!Array.isArray(words) || words.length === 0) {
    return [`its ${what} has no words`];
  }
  const pattern = what === "command" ? WORD_PATTERN : OLD_WORD_PATTERN;
  const allowed =
    what === "command"
      ? "lower case letters, digits and inner hyphens"
      : "lower case letters, digits and inner hyphens or colons";
  return words
    .filter(word => typeof word !== "string" || !pattern.test(word))
    .map(word => `its ${what} word ${quoted(word)} is not ${allowed}`);
}
