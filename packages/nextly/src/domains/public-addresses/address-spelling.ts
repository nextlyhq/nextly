/**
 * How an address is written into a URL: the one spelling every link, canonical
 * tag, sitemap entry, preview link and redirect uses, so a page never names
 * itself one way and is linked another.
 *
 * Each segment is written exactly as stored, percent-encoded as UTF-8 with
 * capital hex digits (RFC 3986 section 2.1, and RFC 3987's mapping of a
 * non-ASCII path to a URI): `ہمارے-بارے-میں` is written
 * `%DB%81%D9%85%D8%A7%D8%B1%DB%92-%D8%A8%D8%A7%D8%B1%DB%92-%D9%85%DB%8C%DA%BA`,
 * which a browser shows as typed. The slug rule stores addresses composed
 * (NFC); the bytes are never recomposed here, since an address field of
 * another name may hold another spelling and its link must name the bytes
 * the lookup matches. A `/` inside a segment is encoded, so a value never
 * steps out of the segment it is placed in.
 *
 * A leaf: it imports nothing, so the route-path entry that reaches it stays one.
 *
 * @module domains/public-addresses/address-spelling
 */

/** One segment of an address as a URL writes it: its UTF-8 bytes, percent-encoded. */
export function addressSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/** Segments of an address joined as a URL path writes them, each by {@link addressSegment}. */
export function addressSegments(segments: readonly string[]): string {
  return segments.map(addressSegment).join("/");
}
