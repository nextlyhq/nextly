/**
 * The id an instance sent under the stored id of another field group's instance is kept under: the
 * one answer for a field holding one instance and for a list's row, held or saved live.
 *
 * @module shared/lib/id-for-kind
 */

import { createHash } from "node:crypto";

/**
 * A UUID derived from `id` and `kind` alone, so every save that sends the pair names the one
 * instance. A caller whose ids are not unique by themselves scopes `id` to where it is one.
 */
export function idForKind(id: string, kind: string): string {
  const hex = createHash("sha256").update(`${kind}\u0000${id}`).digest("hex");
  // Laid out as a version 4, variant 1 UUID, as every instance id the system gives is.
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
