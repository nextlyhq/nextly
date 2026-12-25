/**
 * What an address an AI app sends must look like as text, before anything
 * reads it as a URL.
 *
 * Client IDs and redirect addresses are compared as plain strings, never
 * normalised, so the string the site checks has to be the string a browser
 * or a fetch would act on. Two rules make that hold:
 *
 * - Only printable ASCII, with no space, no quote and no backslash. A
 *   browser reads a backslash as a slash in an https address, so
 *   `https://evil.example\@app.example/` goes to `evil.example` while a
 *   reader taking `@` as the end of a user name sees `app.example`; a space,
 *   a control character or a letter outside ASCII is percent-encoded or
 *   punycoded on the way, so the address used is not the one compared.
 * - Written exactly as the URL standard writes it back (`href`): a lower-case
 *   host, no default port, no `.` or `..` segment, nothing the parser would
 *   rewrite. An address that survives a parse unchanged is one where the
 *   site's reading and the browser's cannot differ.
 *
 * @module oauth/url-text
 */

/** Printable ASCII, from `!` to `~`, without the quote and the backslash. */
const ADDRESS_CHARACTERS = /^[\x21\x23-\x5b\x5d-\x7e]+$/;

/** Whether `text` holds only the characters an address may have. */
export function hasAddressCharacters(text: string): boolean {
  return ADDRESS_CHARACTERS.test(text);
}

/** `text` parsed as a URL, or null when it is not one. */
export function parsedUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Whether `text` is exactly how the URL standard writes `url` back. */
export function isWrittenAsParsed(text: string, url: URL): boolean {
  return url.href === text;
}

/**
 * Whether the authority of `text`, the part between `//` and the next `/`,
 * names a user. Read from the text rather than from the parsed URL, which
 * drops an empty user name (`https://@host/`) without trace.
 */
export function namesAUser(text: string): boolean {
  const start = text.indexOf("//");
  if (start === -1) return false;
  const rest = text.slice(start + 2);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  return authority.includes("@");
}
