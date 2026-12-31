/**
 * What a colour field makes of the text typed in it: the colour its picker
 * and swatch show, and whether the text is a colour at all. Kept apart from
 * the variable editor, which draws the field, for that file's length.
 *
 * @module colour-field-state
 */
import { colourHexOf } from "../../styles/style-colour";

/** Where the picker starts for a value it cannot read: white. */
export const NO_COLOUR = "#ffffff";

/**
 * What a colour field shows for the text in it: the colour the picker reads,
 * what the swatch paints, and whether the text is no colour at all.
 *
 * The swatch follows what is typed, so a value that is not a colour shows as
 * one at once, rather than as the last colour or as black. It is painted only
 * with a colour resolved here (`colourHexOf`), as every swatch is: `var()`,
 * `currentcolor` or `inherit` painted in the panel would take the panel's
 * colours rather than the site's. A colour the browser reads but this package
 * cannot resolve (`oklch()`, a named colour, a variable) leaves the swatch
 * empty and unmarked; only text no browser reads as a colour is marked
 * invalid, and said so in the swatch button's name. While a picker gesture is
 * under way, the picker's colour is what is shown, and the text is not judged.
 */
export function colourFieldState(
  typed: string,
  value: string,
  shown: string | null
): {
  hex: string | undefined;
  paint: string | undefined;
  invalid: boolean;
  said: string;
} {
  const current = typed === "" ? value : typed;
  const invalid = shown === null && typed !== "" && !isColour(current);
  const hex = shown ?? colourHexOf(current, undefined);
  return {
    hex,
    paint: hex,
    invalid,
    said: invalid ? " (not a valid color)" : "",
  };
}

/**
 * Whether `text` is a colour: one this package reads, or the browser does.
 * The one answer both the field's invalid mark and Recent colours read.
 */
export function isColour(text: string): boolean {
  return colourHexOf(text, undefined) !== undefined || isCssColour(text);
}

/**
 * Whether the browser reads `text` as a CSS colour: any colour a stylesheet
 * takes, beyond the hex and `rgb()` the picker reads. False where the
 * browser cannot say.
 */
function isCssColour(text: string): boolean {
  const css = globalThis.CSS as { supports?: unknown } | undefined;
  return typeof css?.supports === "function"
    ? CSS.supports("color", text)
    : false;
}
