/**
 * A short, stable digest of a string: FNV-1a, in base 36.
 *
 * Not for secrecy: it only tells apart two texts where the whole of each is
 * too long to keep, such as two names a plain truncation would merge.
 *
 * @module shared/lib/fnv1a
 */
export function fnv1a36(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, "0");
}
