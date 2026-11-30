/**
 * Text a sign-in page shows that the page did not write: a command line's
 * machine and system names, a platform's city. The one check of it, so each
 * piece is held to the same rule.
 *
 * @module auth/cli-sign-in/plain-text
 */

/**
 * The text trimmed, or null when it is empty, longer than `longest`, or
 * holds a control character, which in a sentence on the page could break
 * the line and pass for words of the page's own.
 */
export function plainText(
  value: string | null,
  longest: number
): string | null {
  if (value === null) return null;
  const text = value.trim();
  if (text === "" || text.length > longest) return null;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return null;
  }
  return text;
}
