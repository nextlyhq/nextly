/**
 * Text sealed for one use of the install's secret, so that only this install
 * can read it back and no one holding it can read what it says.
 *
 * Encrypted and authenticated (AES-256-GCM) under a key derived (HKDF) from
 * the install's secret for the named use alone: text sealed for one use never
 * opens under another. Every generation of the secret the install still reads
 * with opens it, the current one first, so rotating `NEXTLY_SECRET` with the
 * old one in `NEXTLY_SECRET_PREVIOUS` keeps sealed text readable; text sealed
 * under a generation no longer listed does not open.
 *
 * Used for list positions that may name a row the reader may not see: a
 * position anyone could decode would say that row exists, and when it was
 * written.
 *
 * @module shared/lib/sealed-text
 */
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { env } from "./env";
import {
  generationsCurrentFirst,
  type SecretGeneration,
} from "./secret-generations";

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Each use's key, per generation of the secret: derived once and kept, since
 * an HKDF per page is wasted work.
 */
const keys = new Map<string, Map<SecretGeneration, Buffer>>();

function keyFor(use: string, secret: SecretGeneration): Buffer {
  let known = keys.get(use);
  if (!known) {
    known = new Map();
    keys.set(use, known);
  }
  const key = known.get(secret);
  if (key) return key;
  const derived = Buffer.from(hkdfSync("sha256", secret ?? "", "", use, 32));
  known.set(secret, derived);
  return derived;
}

function generations(): SecretGeneration[] {
  return generationsCurrentFirst(env.NEXTLY_SECRET, env.NEXTLY_SECRET_PREVIOUS);
}

/** `plain`, sealed for `use` under the install's current secret, base64url. */
export function sealText(use: string, plain: string): string {
  const [current] = generations();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFor(use, current), iv);
  const sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** The plain text `body` opens to under `secret`, or undefined. */
function openWith(
  use: string,
  body: Buffer,
  secret: SecretGeneration
): string | undefined {
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyFor(use, secret),
      body.subarray(0, IV_BYTES)
    );
    decipher.setAuthTag(body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(body.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return undefined;
  }
}

/**
 * The plain text `sealed` holds, when it was sealed for `use` under a
 * generation of the secret the install still reads with; otherwise undefined,
 * as for text that was changed or was never sealed here.
 */
export function openText(use: string, sealed: string): string | undefined {
  const body = Buffer.from(sealed, "base64url");
  if (body.length <= IV_BYTES + TAG_BYTES) return undefined;
  for (const secret of generations()) {
    const plain = openWith(use, body, secret);
    if (plain !== undefined) return plain;
  }
  return undefined;
}
