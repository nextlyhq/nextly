/**
 * Reading a stored style value as the one CSS keyword it spells, the way the
 * browser does: through the engine's own CSS whitespace, escape decoding,
 * ASCII case folding and CSS-wide keywords, so Position's decisions about a
 * value (`none`, `auto`, a reset) agree with what the page draws.
 *
 * @module css-keyword
 */
import {
  asciiLower,
  decodeIdentifier,
  isCssWideKeyword,
  trimCssWhitespace,
} from "@nextlyhq/blocks-engine";

/**
 * A value's keyword: CSS whitespace trimmed, escapes decoded (`\6e one` is
 * `none`), ASCII case folded. `undefined` for anything not text.
 */
export function keywordOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return asciiLower(decodeIdentifier(trimCssWhitespace(value)));
}

/**
 * A value's space-separated keywords, each read as {@link keywordOf} reads
 * one. Decoded first, so a hex escape's own terminating space (`\73 ize`, which
 * is `size`) is not taken for a separator; an escaped space then splits a
 * word in two (`si\ ze` reads as `si` and `ze`), and neither half is a
 * keyword it was not, which is all a caller asks.
 */
export function keywordsOf(value: unknown): readonly string[] {
  const keyword = keywordOf(value);
  if (keyword === undefined || keyword === "") return [];
  return keyword.split(/[ \t\r\n\f]+/);
}

/**
 * Whether a value, on a property no element takes from its parent and the
 * browser gives no value of its own (a transform, a filter, a size), puts the
 * property back to its initial value: `initial`, `unset`, `revert` and
 * `revert-layer` all do. `inherit` is not among them: it takes the parent's.
 */
export function resetsToInitial(keyword: string | undefined): boolean {
  return (
    keyword !== undefined && keyword !== "inherit" && isCssWideKeyword(keyword)
  );
}
