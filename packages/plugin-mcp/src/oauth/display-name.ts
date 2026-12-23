/**
 * An app's name, made safe to show beside the site's own words.
 *
 * The name comes from the app's own document or from the person who added
 * it by hand, and the consent page shows it marked as given by the app, not
 * verified. Characters that change how text around them reads are taken out
 * first: control characters, the invisible formatting ones (the bidirectional
 * overrides that can make `moc.elgoog` read as `google.com`, zero-width
 * joiners and spaces), and line and paragraph separators. Runs of white space
 * then become one space, and the ends are trimmed.
 *
 * @module oauth/display-name
 */

/** Controls, format characters (bidi overrides, zero-width), line and paragraph separators. */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * `raw` cleaned, or null when nothing is left of it or it is longer than
 * `max` characters (counted as code points, so an emoji is one).
 */
export function cleanDisplayName(raw: string, max: number): string | null {
  // White space first, so a tab or a line break between two words leaves a
  // space rather than joining them; then what stays hidden goes.
  const cleaned = raw
    .replace(/\s+/gu, " ")
    .replace(HIDDEN_CHARACTERS, "")
    .replace(/ {2,}/g, " ")
    .trim();
  if (cleaned === "") return null;
  return [...cleaned].length > max ? null : cleaned;
}
