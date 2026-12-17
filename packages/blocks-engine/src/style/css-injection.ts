/**
 * What may never be in a stored CSS value, whatever property it is for.
 *
 * Apart from `css-color`, which asks this first and then whether a value is a
 * colour, because that second question loads the CSS parser. This one is
 * answered from the text alone, with no import, so a module an entry point
 * reaches without the parser (`format-boundary.test`) can ask it too.
 *
 * @module style/css-injection
 */

/**
 * Value shapes that must never reach a stylesheet, whatever else they look like.
 *
 * Checked BEFORE the colour syntax, because several of them are alphabetic and
 * would otherwise pass as named colours: `expression` is a word.
 *
 * NONE of these carries the `g` flag, and that is load-bearing rather than
 * tidiness. `RegExp.prototype.test` on a global regex resumes from `lastIndex`
 * and updates it, so one shared pattern object carries state between unrelated
 * calls. With a `g` on the backslash pattern, a value of `\x` is reported clean
 * whenever the previous call left `lastIndex` past position 1 — so the guard
 * against `\65 xpression` holding depends on call history, which is the one
 * thing a guard may not do.
 */
const CSS_INJECTION_PATTERNS: readonly RegExp[] = [
  /expression\s*\(/i, // IE CSS expression()
  /url\s*\(/i, // url() — loads an external resource, or executes a protocol
  /-moz-binding/i, // Firefox XBL binding
  /behavior\s*:/i, // IE behavior property
  /\\/, // Backslash — a CSS escape, so `\65 xpression` is `expression`
  /\/\*/, // Comment — breaks out of context, or hides a keyword inside one
  /@import/i, // Loads an external stylesheet
  /@font-face/i, // Exfiltrates via a font request
  /var\s*\(/i, // A custom property can carry an attack set up elsewhere
];

/**
 * A null byte, BUILT rather than written as a regular expression.
 *
 * A pattern for it needs `no-control-regex` suppressed, and a suppression is not
 * available: the convention forbids silencing a lint rule, and the rule is right
 * — a control character written into source is one an editor or a formatter can
 * strip, leaving a check that reads as present and matches nothing.
 * Constructing the character keeps the behaviour and needs no pattern.
 */
const NUL = String.fromCharCode(0);

/**
 * Control characters and runs of whitespace flattened out of a CSS value.
 *
 * Exported for the same reason as {@link hasCssInjection}: the CMS normalizes a
 * whole inline style string before splitting it into declarations, and a second
 * implementation of "what counts as the same value" is how one surface starts
 * accepting what the other rejects.
 */
export function normalizeCssValue(value: string): string {
  return value
    .replaceAll(NUL, "")
    .replace(/[\t\n\r]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a CSS value carries a shape that must never reach a stylesheet.
 *
 * Exported because the same list answers this for a whole inline style string
 * and not only for a colour, and a second copy is how the two answers drift.
 */
export function hasCssInjection(value: string): boolean {
  if (typeof value !== "string") return true;
  // Asked of the ORIGINAL value: normalizing strips the byte, so a check on
  // the flattened text could never see one and would read as present while
  // matching nothing.
  if (value.includes(NUL)) return true;
  const flattened = normalizeCssValue(value);
  return CSS_INJECTION_PATTERNS.some(pattern => pattern.test(flattened));
}
