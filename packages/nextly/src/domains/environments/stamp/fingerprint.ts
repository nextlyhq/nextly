/**
 * The fingerprint of where a site keeps its media, as its stamp records it:
 * the same for the same place, different for another, and never the place
 * itself. A copy of a database started against the same storage keeps the
 * same fingerprint, which is how two sites sharing one bucket can be told.
 *
 * @module domains/environments/stamp/fingerprint
 * @experimental
 */

import { createHash } from "node:crypto";

/**
 * `sha256:` and the first 32 hex characters of the SHA-256 of `description`
 * (`MediaStorage.locationDescription`).
 */
export function storageFingerprint(description: string): string {
  const digest = createHash("sha256").update(description).digest("hex");
  return `sha256:${digest.slice(0, 32)}`;
}
