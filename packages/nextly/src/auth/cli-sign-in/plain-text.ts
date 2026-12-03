/**
 * Text a sign-in page shows that the page did not write: a command line's
 * machine and system names, a platform's city. The one check of it, so each
 * piece is held to the same rule.
 *
 * @module auth/cli-sign-in/plain-text
 */

/**
 * Characters that are not seen but change what is: format characters (a
 * right-to-left override or isolate, which shows the letters after it in
 * another order; a zero-width space or joiner, which hides inside a word)
 * and the line and paragraph separators, which break a line as `\n` does.
 */
const UNSEEN = /[\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * The text trimmed, or null when it is empty, longer than `longest`, or
 * holds a control or unseen character, which in a sentence on the page
 * could break the line, or make a name read as other words than it holds.
 */
export function plainText(
  value: string | null,
  longest: number
): string | null {
  if (value === null) return null;
  const text = value.trim();
  if (text === "" || text.length > longest || UNSEEN.test(text)) return null;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return null;
  }
  return text;
}
