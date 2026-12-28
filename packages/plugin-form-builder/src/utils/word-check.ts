/**
 * The check every word an author saves in the admin passes, on the screen as
 * it is typed and in the route that stores it: a word keeps each placeholder
 * its default uses (`{min}`, `{max}`, `{size}`), since the form fills them in
 * with the field's own numbers; it names no other, which would reach visitors as the
 * raw braces; and it is short enough to draw beside a field. A blank word is
 * never refused: it means "use the default".
 *
 * @module utils/word-check
 */
import { BUILT_IN_VISITOR_WORDS, type VisitorWords } from "./visitor-words";

/** The longest word an author may save, in characters. */
export const WORD_LENGTH_LIMIT = 200;

/** A placeholder as a word spells it: a name in braces. */
const PLACEHOLDER = /\{([^{}\s]*)\}/g;

/** The placeholders `text` names, in order, each once. */
function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map(match => match[0]))];
}

/**
 * What a placeholder of `key` shows a visitor: a rule of one number names it
 * `{min}`, and says "the number of picks" rather than "the fewest".
 */
function shows(key: keyof VisitorWords, placeholder: string): string {
  if (placeholder === "{size}") return "the largest file the field takes";
  if (placeholder === "{max}") return "the most picks";
  return key.endsWith("Exactly") ? "the number of picks" : "the fewest picks";
}

/**
 * Why `text` can't be saved as the word `key`, in words for the author; none
 * where it can.
 */
export function wordProblem(
  key: keyof VisitorWords,
  text: string
): string | undefined {
  const word = text.trim();
  if (word === "") return undefined;
  if (word.length > WORD_LENGTH_LIMIT) {
    return `Use ${WORD_LENGTH_LIMIT} characters or fewer.`;
  }
  // The English default names every placeholder the word is filled in with.
  const needed = placeholdersIn(BUILT_IN_VISITOR_WORDS.en[key]);
  const named = placeholdersIn(word);
  const dropped = needed.find(placeholder => !named.includes(placeholder));
  if (dropped !== undefined) {
    return `Keep ${dropped}: it shows ${shows(key, dropped)}.`;
  }
  const unknown = named.find(placeholder => !needed.includes(placeholder));
  if (unknown !== undefined) {
    const allowed =
      needed.length === 0
        ? "This word takes no placeholders."
        : `This word can use ${needed.join(" and ")}.`;
    return `${unknown} can't be used here. ${allowed}`;
  }
  return undefined;
}
