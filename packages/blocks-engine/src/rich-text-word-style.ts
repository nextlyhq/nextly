/**
 * The mark that names a word style on a few words of rich text, read once for
 * every surface that keeps or draws rich text: the one-paragraph restriction,
 * the React renderer and the CMS's HTML. The styles themselves, and the CSS
 * they become, are the site's (`style/word-styles`); this is only the words'
 * side, so reading a stored passage needs no style compiler.
 *
 * The mark is kept in the text node's own per-node state, Lexical's place for
 * data a node carries beside its text, format and style:
 * `{ "type": "text", "text": "Growth", "$": { "wordStyle": "accent" } }`. It
 * names the style by its stable id, never by its look or its name, and is
 * drawn as the class `nx-w-<id>`.
 *
 * @module rich-text-word-style
 */
import { isPlainRecord } from "./plain-record";

/** The prefix of the class a word style is drawn with. */
export const WORD_STYLE_CLASS_PREFIX = "nx-w-";

/**
 * The key of a text node's per-node state that names its word style: stored
 * as `"$": { "wordStyle": "<id>" }`.
 */
export const WORD_STYLE_STATE_KEY = "wordStyle";

/** The longest id a word style may have. */
export const MAX_WORD_STYLE_ID_LENGTH = 48;

/**
 * An id's grammar: lowercase letters and digits in dash-separated parts,
 * starting with a letter. It reaches a class name and a selector, so it is
 * held to a grammar rather than escaped.
 */
const WORD_STYLE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Whether `value` is an id a word style may have. */
export function isWordStyleId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_WORD_STYLE_ID_LENGTH &&
    WORD_STYLE_ID.test(value)
  );
}

/** The class a word style's words are drawn with. */
export function wordStyleClassName(id: string): string {
  return `${WORD_STYLE_CLASS_PREFIX}${id}`;
}

/**
 * The word style a stored text node names, or `undefined`: read from its
 * per-node state, and only an id this format can draw, so nothing else a
 * stored node carries there reaches a class name.
 */
export function wordStyleOf(node: unknown): string | undefined {
  if (!isPlainRecord(node)) return undefined;
  const state = node.$;
  if (!isPlainRecord(state)) return undefined;
  const id = state[WORD_STYLE_STATE_KEY];
  return isWordStyleId(id) ? id : undefined;
}

/**
 * Whether a stored text node's per-node state holds anything beyond a word
 * style this format can draw: a value the restriction to one paragraph
 * leaves out, and says it left out.
 */
export function holdsOtherWordState(node: unknown): boolean {
  if (!isPlainRecord(node) || node.$ === undefined) return false;
  if (!isPlainRecord(node.$)) return true;
  return Object.keys(node.$).some(
    key => key !== WORD_STYLE_STATE_KEY || wordStyleOf(node) === undefined
  );
}
