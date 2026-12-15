/**
 * The words for word styles: the site's named looks for a few words, made
 * in Design › Text and offered in the text toolbar as "Word style".
 *
 * One place for both, so the toolbar and the Design panel call a style, and
 * describe one, the same way. A style is described by what it does to the
 * words around it ("a bit bigger, Brand color"), as the toolbar's choices
 * say it; never by a typed size, which the toolbar does not offer.
 *
 * @module glossary/word-style-words
 */
import type { WordStyle } from "@nextlyhq/blocks-engine";

/** What the toolbar and the Design panel say about word styles. */
export const WORD_STYLE_WORDS = {
  /** The toolbar's button and its choices' name. */
  wordStyle: "Word style",
  /** The choice that takes a style off. */
  none: "None",
  /** What None does to the words. */
  noneNote: "as the text around it",
  /** Why the button does nothing with only a caret. */
  selectFirst: "Select words to give them a word style",
  /** The choices of a site with no word styles yet. */
  noneYet: "No word styles yet. A designer makes them in Design › Text.",
} as const;

/** How a style's size reads beside the text around it. */
function sizeWords(size: number): string | undefined {
  if (size < 100) return "smaller";
  if (size === 100) return undefined;
  return size <= 125 ? "a bit bigger" : "much bigger";
}

/** How a style's weight reads, where it has one. */
function weightWords(weight: number | undefined): string | undefined {
  if (weight === undefined) return undefined;
  if (weight <= 300) return "light";
  if (weight === 400) return "regular";
  if (weight === 500) return "medium";
  if (weight === 600) return "semibold";
  return "bold";
}

/**
 * A word style described in a few plain words, as the toolbar lists it: its
 * size beside the text around it, then its color and weight where it has
 * them ("a bit bigger, Brand color, bold"). `colorName` names its color: the
 * site color's own name, or `undefined` for a color of its own.
 */
export function describeWordStyle(
  style: Pick<WordStyle, "size" | "color" | "weight">,
  colorName: string | undefined
): string {
  const parts = [
    sizeWords(style.size),
    style.color === undefined
      ? undefined
      : colorName === undefined
        ? "own color"
        : `${colorName} color`,
    weightWords(style.weight),
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? "same as the text around it" : parts.join(", ");
}
