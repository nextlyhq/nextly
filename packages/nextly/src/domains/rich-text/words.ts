/**
 * Where words begin and end in a text, for everything that compares two texts by their words: how a
 * change is aligned with what is stored, which words lost a look, which line an edit means.
 *
 * A script that is written without spaces has no sign between its words, so each of its characters
 * is one by itself, with the marks on it.
 *
 * @module domains/rich-text/words
 */

const UNSPACED =
  "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}";
const LETTER = "[\\p{L}\\p{N}\\p{M}_]";
const WORD = `[${UNSPACED}]\\p{M}*|(?:(?![${UNSPACED}])${LETTER})+`;
/** Any other character, with what is shown as one with it: an emoji's colour, a flag's two halves. */
const SIGN =
  "(?:\\p{RI}\\p{RI}|[^])(?:[\\p{M}\\p{EMod}\\uFE0E\\uFE0F]|\\u200D[^\\s])*";

const WORDS = new RegExp(WORD, "gu");
const WORDS_AND_SIGNS = new RegExp(`${WORD}|[^\\s\\p{L}\\p{N}\\p{M}_]+`, "gu");
const PARTS = new RegExp(`${WORD}|${SIGN}`, "gu");
const HAS_LETTER = new RegExp(LETTER, "u");

export const hasLetter = (text: string): boolean => HAS_LETTER.test(text);

/** The words of a text, and each run of signs beside them, with where they start. */
export const wordsAndSigns = (
  text: string
): Iterable<{ readonly 0: string; readonly index: number }> =>
  text.matchAll(WORDS_AND_SIGNS);

/** The words of a text as they are written. */
export const wordsOf = (text: string): readonly string[] =>
  text.match(WORDS) ?? [];

/** The words of a text, whatever their case. */
export const wordSet = (text: string): ReadonlySet<string> =>
  new Set(wordsOf(text.toLowerCase()));

/** All of a text in the parts that stay whole when it changes: words, spaces and signs. */
export const partsOf = (text: string): readonly string[] =>
  text.match(PARTS) ?? [];

/** A text of at most `length` characters, cut between two of them. */
export function cutShort(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - 3).replace(/[\uD800-\uDBFF]$/, "")}...`;
}
