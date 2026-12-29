/**
 * Which addresses a stored rich text link or image may be written with: the
 * one rule the HTML and the Markdown converter both ask.
 *
 * It imports nothing, so a converter that is loaded on demand can ask it
 * without loading the other one.
 *
 * @module lib/rich-text-address
 */

/**
 * Validates that a URL uses a safe protocol (allowlist approach).
 * Blocks javascript:, vbscript:, data:, and any other non-standard protocol.
 * Normalizes control characters (tab, newline, CR, null byte) before checking
 * to prevent bypass via whitespace insertion.
 */
export function isUrlSafe(url: unknown): url is string {
  if (!url || typeof url !== "string") return false;
  const normalized = url
    .replace(/[\t\n\r\0]/g, "")
    .trim()
    .toLowerCase();
  if (!normalized) return false;
  // Allow relative URLs, anchors, query strings
  if (/^[/#?]/.test(normalized)) return true;
  // Allow safe protocols
  if (/^https?:\/\//.test(normalized)) return true;
  if (normalized.startsWith("mailto:")) return true;
  if (normalized.startsWith("tel:")) return true;
  // Block anything with a colon (unknown/dangerous protocol)
  if (normalized.includes(":")) return false;
  // Allow bare paths (no protocol — treated as relative by browsers)
  return true;
}
