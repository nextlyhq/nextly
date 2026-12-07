/**
 * A short mark telling one plugin-defined person from another in the
 * Activity log's words, never their id.
 *
 * A plugin's id for a person may be their address, and an address is
 * guessable enough that a plain hash of it names it, so the mark is keyed:
 * an HMAC under a key derived (HKDF) from the install's secret for this use
 * alone. The same person reads with the same mark while the secret stands.
 *
 * @module domains/audit/principal-mark
 */
import { createHmac, hkdfSync } from "node:crypto";

import { env } from "../../shared/lib/env";

/** What this use of the install's secret is called. */
const MARK_KEY_INFO = "nextly activity log principal mark";

/** How many hex characters of the mark a reader is shown. */
const MARK_LENGTH = 6;

/** The key, derived once per secret and kept. */
let derived: { secret: string | undefined; key: Buffer } | undefined;

function markKey(): Buffer {
  const secret = env.NEXTLY_SECRET;
  if (derived !== undefined && derived.secret === secret) return derived.key;
  const key = Buffer.from(
    hkdfSync("sha256", secret ?? "", "", MARK_KEY_INFO, 32)
  );
  derived = { secret, key };
  return key;
}

/** The mark of the person of `kind` with `id` in their plugin. */
export function principalMark(kind: string, id: string): string {
  return createHmac("sha256", markKey())
    .update(`${kind}\u0000${id}`)
    .digest("hex")
    .slice(0, MARK_LENGTH);
}
