/**
 * Text counted in the characters people see, for every limit set on what an
 * author types: a letter with its marks (an Urdu letter with its zer), an
 * emoji family joined by zero-width joiners, a flag and a letter with a
 * separate accent are each one. `string.length` counts UTF-16 units instead,
 * so an emoji counts two and a family eleven, and a limit read that way is
 * a different limit for every script.
 *
 * One implementation for the editor, the server and every import, so a text
 * the field accepts is never refused when it is saved. The boundaries are
 * Unicode's extended grapheme clusters (UAX #29), as the platform's
 * `Intl.Segmenter` finds them; where a runtime has no segmenter, code points
 * are counted, which at least never splits a character in two.
 *
 * @module characters
 */

/**
 * The segmenter, made once: building one is far dearer than a count. Null
 * where the runtime has none. Grapheme boundaries do not depend on the
 * language, so no locale is named.
 */
const SEGMENTER: Intl.Segmenter | null =
  typeof Intl === "object" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** `text`'s characters as people see them, in order. */
export function charactersOf(text: string): string[] {
  if (SEGMENTER === null) return Array.from(text);
  return Array.from(SEGMENTER.segment(text), part => part.segment);
}

/** How many characters `text` holds, counted as people see them. */
export function countCharacters(text: string): number {
  if (SEGMENTER === null) return Array.from(text).length;
  let count = 0;
  // Counted as the segments go by, so a long text makes no array of them.
  for (const _part of SEGMENTER.segment(text)) count += 1;
  return count;
}

/**
 * The first `max` characters of `text`, as people see them: what a text is
 * shortened to where shortening is the rule, never cutting inside a letter
 * with its marks or an emoji. `text` itself when it is no longer.
 */
export function firstCharacters(text: string, max: number): string {
  if (max <= 0) return "";
  if (SEGMENTER === null) return Array.from(text).slice(0, max).join("");
  let kept = 0;
  for (const part of SEGMENTER.segment(text)) {
    if (kept === max) return text.slice(0, part.index);
    kept += 1;
  }
  return text;
}

/**
 * Characters that draw nothing: Unicode's white space (spaces of every
 * width, tabs, line breaks), its default-ignorable code points (zero-width
 * spaces and joiners, the word joiner, the byte order mark, direction marks,
 * the soft hyphen, variation selectors, Hangul fillers) and control
 * characters.
 */
const INVISIBLE_ONLY =
  /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}]*$/u;

/**
 * Whether `text` holds nothing a reader would see: empty, or only the
 * characters above. A name or a title like that reads as blank wherever it
 * is shown, so a field that needs one refuses it as it refuses an empty one.
 */
export function isInvisibleText(text: string): boolean {
  return INVISIBLE_ONLY.test(text);
}
