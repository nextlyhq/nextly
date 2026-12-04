/**
 * Text counted in the characters a reader sees, for anything that cuts a
 * name or a value short: an emoji or a letter joined with its accent is one
 * grapheme, so a cut never splits it across an ellipsis.
 *
 * @module graphemes
 */

/**
 * A text's graphemes, as the platform segments them; by code point where it
 * has no segmenter, which at least never splits a character in two.
 */
export function graphemesOf(text: string): string[] {
  if (typeof Intl.Segmenter !== "function") return Array.from(text);
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segments.segment(text), part => part.segment);
}
