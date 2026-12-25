/**
 * An app's name, made safe to show beside the site's own words.
 *
 * The name comes from the app's own document or from the person who added
 * it by hand, and the consent page shows it marked as given by the app, not
 * verified. What changes how the text around it reads, or hides that the
 * name is blank, is taken out first:
 *
 * - control characters, the invisible formatting ones (the bidirectional
 *   overrides that can make `moc.elgoog` read as `google.com`, zero-width
 *   joiners and spaces), and line and paragraph separators;
 * - characters that draw nothing but are not formatting characters: the
 *   Hangul fillers, the blank Braille pattern, the combining grapheme joiner
 *   and Khmer's inherent vowels, all of which make an empty-looking name
 *   that is not empty;
 * - long runs of combining marks, which stack above and below the line over
 *   whatever is next to the name. The name is put in composed form first, so
 *   an accented letter is one character, and then each run keeps its first
 *   two marks, which is as many as a written language stacks on a letter.
 *
 * Runs of white space then become one space, and the ends are trimmed.
 *
 * @module oauth/display-name
 */

/** Controls, format characters (bidi overrides, zero-width), line and paragraph separators. */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Characters that draw nothing yet are letters or marks: U+115F and U+1160
 * (Hangul choseong and jungseong fillers), U+3164 and U+FFA0 (Hangul fillers),
 * U+2800 (Braille blank), U+034F (combining grapheme joiner), U+17B4 and
 * U+17B5 (Khmer inherent vowels). The last three are combining marks, so each
 * is its own alternative rather than a member of the class: in a class a mark
 * reads as joined to the character before it.
 */
const BLANK_CHARACTERS =
  /[\u115F\u1160\u3164\uFFA0\u2800]|\u034F|\u17B4|\u17B5/gu;

/** A run of more than two combining marks; the first two are kept. */
const MARK_RUN = /(\p{M}{2})\p{M}+/gu;

/**
 * `raw` cleaned, or null when nothing is left of it or it is longer than
 * `max` characters (counted as code points, so an emoji is one).
 */
export function cleanDisplayName(raw: string, max: number): string | null {
  // White space first, so a tab or a line break between two words leaves a
  // space rather than joining them; then what stays hidden goes.
  const cleaned = raw
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(HIDDEN_CHARACTERS, "")
    .replace(BLANK_CHARACTERS, "")
    .replace(MARK_RUN, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
  if (cleaned === "") return null;
  return [...cleaned].length > max ? null : cleaned;
}
