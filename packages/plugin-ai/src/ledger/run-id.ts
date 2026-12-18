import { randomBytes } from "node:crypto";

/**
 * A new run's id, made before its ledger row is written, so a row that can't
 * be written is still named in the log by the id it would have had. A
 * UUIDv7, as the row's own generated key is: the time first, in
 * milliseconds, so ids sort in the order runs were recorded, then random
 * bits.
 */
export function newRunId(now: number = Date.now()): string {
  const bytes = randomBytes(16);
  // 48 bits of milliseconds, most significant first.
  let time = now;
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }
  // The version (7) and the RFC 9562 variant, over the random bits there.
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
