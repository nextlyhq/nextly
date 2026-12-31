/**
 * One CSS-colour policy, for every surface that puts a stored colour on a page.
 *
 * A rich-text button carries `bgColor` and `textColor` as stored text, and both
 * reach a `style` attribute: the CMS writes one by serialising to an HTML
 * string, the React renderer writes one through a style object. Neither escapes
 * a `;`, so an unchecked value does not merely style a button — it closes the
 * declaration and opens its own. A value of
 * `red;position:fixed;inset:0;background-image:url(https://example.test/x)` is
 * a full-page overlay and an outbound request, from a field an author is
 * invited to type into.
 *
 * The two surfaces have to agree, and the only way they can is to read the same
 * module. `blocks-react` may not import the CMS, and the CMS's own copy of this
 * lived in a package the renderer cannot reach — so it lives here, which both
 * already depend on.
 *
 * @module style/css-color
 */

import { hasCssInjection } from "./css-injection";
import { checkColorValue } from "./css-value";

/**
 * A stored colour safe to write into a `style` attribute, or `undefined`.
 *
 * `undefined` rather than a substituted colour, because what a refused value
 * should become is the caller's decision and it differs: a filled button needs
 * a visible default, an outline button needs to inherit the text around it.
 */
export function cssColor(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  if (hasCssInjection(value)) return undefined;
  const trimmed = value.trim();
  /*
   * WHETHER it is a colour is `checkColorValue`'s question, not this module's.
   * That one parses the value with css-tree, decodes escapes, holds the CSS
   * named colours as the closed set they are, and knows `oklch()` and
   * `color-mix()` — where the hand-written patterns that used to be here
   * accepted any alphabetic word as a colour, `banana` included, and refused
   * every syntax added to CSS since they were written.
   *
   * The SAFETY question stays here, and is asked first. `checkColorValue`
   * accepts `var(--x)` because a custom property may legitimately hold a
   * colour; this module refuses it, because a value assembled elsewhere is
   * exactly what a stored style should not be able to pull into a page.
   */
  return checkColorValue(trimmed) === null ? trimmed : undefined;
}
