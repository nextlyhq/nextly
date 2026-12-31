/**
 * The PKCE check of a browser sign-in (RFC 7636, S256 only).
 *
 * The command line makes a random verifier, keeps it, and sends only its
 * SHA-256, the challenge, when it starts the sign-in. The code the browser
 * carries back to it is useless without the verifier, so a code that leaks
 * on the way (a browser extension, a history entry, another program on the
 * machine listening for the redirect) cannot be spent by anyone else.
 *
 * The `plain` method, where the challenge is the verifier, is not offered:
 * it protects nothing once the challenge has been seen.
 *
 * @module auth/cli-sign-in/pkce
 */
import { createHash, timingSafeEqual } from "node:crypto";

/** A verifier: 43 to 128 of RFC 7636's unreserved characters. */
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

/** A challenge: an unpadded base64url SHA-256, 43 characters. */
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Whether the value has a challenge's shape. */
export function isPkceChallenge(value: unknown): value is string {
  return typeof value === "string" && CHALLENGE_PATTERN.test(value);
}

/**
 * Whether the verifier is the one the challenge was made from. Compared in
 * constant time.
 */
export function pkceVerifierHolds(
  verifier: string,
  challenge: string
): boolean {
  if (!VERIFIER_PATTERN.test(verifier) || !isPkceChallenge(challenge)) {
    return false;
  }
  const expected = Buffer.from(
    createHash("sha256").update(verifier).digest("base64url")
  );
  const presented = Buffer.from(challenge);
  return (
    expected.length === presented.length && timingSafeEqual(expected, presented)
  );
}
