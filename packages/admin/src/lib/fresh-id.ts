/**
 * A fresh id made in the browser: one implementation for every id the admin
 * mints before the server sees it, such as a dashboard card's placement or a
 * new repeater row.
 *
 * @module lib/fresh-id
 */

/**
 * A standard version 4 UUID, in every context: the server keeps a new field
 * group instance's id only where it is a UUID, so each language's text lands
 * on the one instance.
 *
 * `crypto.randomUUID` where it exists. It needs a secure context, so a site
 * served over plain HTTP, and jsdom without one, leave it undefined; there the
 * same UUID is built from `crypto.getRandomValues`, which every context offers,
 * by RFC 9562's recipe: sixteen random bytes with the version and variant bits
 * set. Where even that is missing the bytes come from `Math.random`: these ids
 * are opaque and never a secret, so uniqueness is the whole requirement.
 */
export function freshId(): string {
  const generator = globalThis.crypto;
  if (typeof generator?.randomUUID === "function") {
    return generator.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof generator?.getRandomValues === "function") {
    generator.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  // Version 4 in the high nibble of byte 6; the RFC variant, binary 10, in the top bits of byte 8.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10, 16),
  ]
    .map(group => group.join(""))
    .join("-");
}
