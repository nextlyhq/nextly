/**
 * SVG Security Utilities
 *
 * The headers an SVG is served with. An SVG is a document: opened directly
 * in a browser (an address pasted or a link followed, not an `<img>`, which
 * never runs script), it runs embedded `<script>`, event handlers and
 * `<foreignObject>` content. Uploads are sanitized, so stored SVGs carry none
 * of that; these headers are the second line, for whatever a sanitizer
 * misses and for files stored before it ran.
 *
 * Nextly sends them itself at every address it serves a file from on the
 * site's own origin: `/api/media/<id>/raw`, the uploads route, and, through
 * `nextlyUploadHeaders` (`nextly/next`), Next.js's static serving of local
 * uploads in `public/`. Cloud storage serves its files from its own host,
 * apart from the site, and SVGs uploaded there are stored with
 * `Content-Disposition: attachment`; a CDN in front of one can send these
 * same headers with a response-header policy:
 *
 * ```
 * Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox
 * X-Content-Type-Options: nosniff
 * ```
 *
 * @example Custom Next.js route (proxy pattern)
 * ```typescript
 * import { getSvgSecurityHeaders, isSvgMimeType } from 'nextly/storage';
 *
 * export async function GET(req: Request) {
 *   const file = await fetchFromStorage(req);
 *   const headers = new Headers();
 *   headers.set('Content-Type', file.mimeType);
 *
 *   if (isSvgMimeType(file.mimeType)) {
 *     for (const [key, value] of Object.entries(getSvgSecurityHeaders())) {
 *       headers.set(key, value);
 *     }
 *   }
 *
 *   return new Response(file.buffer, { headers });
 * }
 * ```
 */

// ============================================================
// Constants
// ============================================================

/**
 * Content-Security-Policy header value for SVG responses, modelled on the
 * policy GitHub serves users' raw files under.
 *
 * - `default-src 'none'` — nothing loads or runs: no script of any kind
 *   (inline, event handlers, `<script>`, `<foreignObject>`), no fetch, no
 *   frame, no font, no external image
 * - `img-src data:` — except an image embedded in the file itself
 * - `style-src 'unsafe-inline'` — inline styles, which SVGs commonly use
 *   for legitimate styling
 * - `sandbox` — the document gets an origin of its own, so even a policy
 *   bypass reaches no cookie, storage or page of the site, and can submit
 *   no form and open no window
 *
 * It governs the SVG only when it is opened as a document: an `<img>` or a
 * CSS background draws it as before.
 */
export const SVG_CSP_HEADER =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox" as const;

// ============================================================
// Helpers
// ============================================================

/**
 * Check if a MIME type is SVG.
 *
 * @param mimeType - MIME type string to check
 * @returns `true` if the MIME type is `image/svg+xml`
 */
export function isSvgMimeType(mimeType: string): boolean {
  return mimeType.toLowerCase().trim() === "image/svg+xml";
}

/**
 * Get the full set of security headers that should be applied to SVG responses.
 *
 * Returns headers that prevent script execution while preserving SVG rendering:
 * - `Content-Security-Policy` — blocks scripts and loads, and sandboxes the
 *   document ({@link SVG_CSP_HEADER})
 * - `X-Content-Type-Options: nosniff` — prevents MIME type sniffing
 *
 * @returns Record of header name → value pairs
 */
export function getSvgSecurityHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy": SVG_CSP_HEADER,
    "X-Content-Type-Options": "nosniff",
  };
}
