/**
 * An app's name, made safe to show beside the site's own words, and the form
 * two names are compared in.
 *
 * The name comes from the app's own document or from the person who added
 * it by hand, and the consent page shows it marked as given by the app, not
 * verified. What changes how the text around it reads, or hides that the
 * name is blank, is taken out:
 *
 * - every character that draws nothing: controls, the invisible formatting
 *   ones (the bidirectional overrides that can make `moc.elpmaxe` read as
 *   `example.com`, zero-width joiners and spaces), line and paragraph
 *   separators, every default-ignorable code point (variation selectors, the
 *   Hangul fillers, the combining grapheme joiner, Khmer's inherent vowels,
 *   tag characters) and the blank Braille pattern. Inside a whole emoji, as
 *   Unicode recommends emoji be written, the variation selector, joiners,
 *   keycap and tag characters it is made of stay, so 👩🏽‍💻, ❤️ and a
 *   subdivision flag look as meant; anywhere else they go;
 * - long runs of combining marks, which stack above and below the line over
 *   whatever is next to the name. Each run keeps its first six marks.
 *   Written languages put several on one letter: Burmese words put up to
 *   five (`လျှော့`), Tibetan stacks three or four, and a tower made to spill
 *   over the line has many more.
 *
 * The name is put in composed form once what draws nothing is gone, so a
 * letter and its accent are one character however they were sent, then runs
 * of white space become one space and the ends are trimmed. A name with no
 * letter, number or symbol left is refused: it would look blank.
 *
 * @module oauth/display-name
 */

/**
 * A whole emoji, as Unicode recommends it be written: one of the sequences it
 * lists, which may hold a variation selector, joiners, a keycap or tag
 * characters. Captured, so a split keeps it as a part of its own.
 */
const EMOJI = /(\p{RGI_Emoji})/v;

/**
 * Characters that draw nothing: controls, format characters, line and
 * paragraph separators, default-ignorable code points, and U+2800, the blank
 * Braille pattern, which is a symbol yet draws nothing.
 */
const HIDDEN_CHARACTERS =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** A run of more than six combining marks; the first six are kept. */
const MARK_RUN = /(\p{M}{6})\p{M}+/gu;

/** What a name must hold to be seen: a letter, a number or a symbol (an emoji is one). */
const VISIBLE = /[\p{L}\p{N}\p{S}]/u;

/** `text` without what draws nothing, outside the whole emoji it holds. */
function withoutHidden(text: string): string {
  return text
    .split(EMOJI)
    .map((part, index) =>
      // A split on a captured pattern puts each emoji at an odd index.
      index % 2 === 1 ? part : part.replace(HIDDEN_CHARACTERS, "")
    )
    .join("");
}

/**
 * `raw` cleaned, or null when nothing visible is left of it or it is longer
 * than `max` characters (counted as code points, so an emoji is one).
 */
export function cleanDisplayName(raw: string, max: number): string | null {
  // White space first, so a tab or a line break between two words leaves a
  // space rather than joining them; then what draws nothing goes, and only
  // then is the name composed, so an accent a hidden character kept apart
  // from its letter joins it.
  const cleaned = withoutHidden(raw.replace(/\s+/gu, " "))
    .normalize("NFC")
    .replace(MARK_RUN, "$1")
    .normalize("NFC")
    .replace(/ {2,}/g, " ")
    .trim();
  if (!VISIBLE.test(cleaned)) return null;
  return [...cleaned].length > max ? null : cleaned;
}

/**
 * The form two cleaned names are compared in: in lower case, and without the
 * characters inside an emoji that draw nothing, so an emoji drawn as an emoji
 * (❤️) and the same character drawn as text (❤), which many systems show
 * alike, are one name.
 */
export function comparableName(cleaned: string): string {
  return cleaned.replace(HIDDEN_CHARACTERS, "").toLowerCase();
}
