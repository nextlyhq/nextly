/**
 * The short code of a phone sign-in: what the terminal shows, the person
 * types at the link (or the link carries), and the page shows again to
 * compare.
 *
 * Eight letters from twenty consonants (RFC 8628 §6.1): no vowels, so no
 * word is spelled by chance, and no digits, so nothing is mistaken for a
 * letter. About 34 bits, against which the code's ten minutes and the entry
 * limit leave a guesser no real chance.
 *
 * @module auth/cli-sign-in/user-code
 */
import { randomInt } from "node:crypto";

const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const LENGTH = 8;
const CODE_PATTERN = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

/** A new code, drawn uniformly from the alphabet. */
export function newUserCode(): string {
  let code = "";
  for (let i = 0; i < LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/** The code as a person reads it: two halves joined by a dash. */
export function formatUserCode(code: string): string {
  return `${code.slice(0, LENGTH / 2)}-${code.slice(LENGTH / 2)}`;
}

/**
 * The code as typed, read back: any case, with or without the dash and
 * spaces. Null when what is left is not a code.
 */
export function normalizeUserCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  return CODE_PATTERN.test(code) ? code : null;
}
