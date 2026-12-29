/**
 * Text someone outside the site gave (a computer's name, an agent's, a
 * plugin's title), made safe to show beside the site's own words.
 *
 * What draws nothing is taken out: controls, the invisible formatting
 * characters (the bidirectional overrides that can make `moc.elpmaxe` read as
 * `example.com`, zero-width joiners and spaces), line and paragraph
 * separators, every default-ignorable code point and the blank Braille
 * pattern. Inside a whole emoji, as Unicode recommends emoji be written, the
 * joiners and selectors it is made of stay. Long runs of combining marks,
 * which stack over the line above, keep their first six; written languages
 * put up to five on one letter.
 *
 * @module shared/lib/shown-text
 */

/** A whole emoji; captured, so a split keeps it as a part of its own. */
const EMOJI = /(\p{RGI_Emoji})/v;

/** Characters that draw nothing. */
const HIDDEN_CHARACTERS =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** A run of more than six combining marks; the first six are kept. */
const MARK_RUN = /(\p{M}{6})\p{M}+/gu;

/** What text must hold to be seen: a letter, a number or a symbol. */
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
 * `raw` cleaned, cut to `max` characters (code points, the "…" that says it
 * was cut included), or null when nothing visible is left of it.
 */
export function shownText(
  raw: string | null | undefined,
  max: number
): string | null {
  if (raw === null || raw === undefined) return null;
  // White space first, so a line break between two words leaves a space
  // rather than joining them; then what draws nothing goes, and only then is
  // the text composed, so an accent a hidden character kept apart joins its
  // letter.
  const cleaned = withoutHidden(raw.replace(/\s+/gu, " "))
    .normalize("NFC")
    .replace(MARK_RUN, "$1")
    .normalize("NFC")
    .replace(/ {2,}/g, " ")
    .trim();
  if (!VISIBLE.test(cleaned)) return null;
  const characters = [...cleaned];
  return characters.length <= max
    ? cleaned
    : `${characters
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}
