/**
 * The preview routes: preview links and preview URLs.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * Preview links:
 *
 * - `POST /api/nextly/preview-links` mints a link for one document;
 * - `GET /api/nextly/preview-links?…` lists one document's live links;
 * - `POST /api/nextly/preview-links/:id/revoke` revokes one link;
 * - `POST /api/nextly/preview-links/revoke` revokes one document's links, or,
 *   with no document in the body, every link ever issued.
 *
 * Every change is a POST: minting issues a bearer credential and revoking ends
 * them. Neither is safe to repeat from a browser's history or to prefetch,
 * which is what a GET invites. The list is the one read.
 */
export function parsePreviewLinkRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod === "GET") {
    // Only the collection itself is listed; a path naming more is refused.
    if (id !== undefined) return null;
    return {
      service: "previewLinks",
      operation: "list",
      method: "listPreviewLinks",
      routeParams,
    };
  }

  if (httpMethod !== "POST") return null;
  // Anything deeper than the known paths is refused rather than falling
  // through to the nearest match. Ignoring the extra segments would make
  // `/preview-links/revoke/anything` revoke every link on the site, which is
  // the most destructive thing these endpoints do.
  if (subId !== undefined) return null;

  // One link: `/:id/revoke`. `revoke` itself is never a link's id, so the
  // revoke-all path cannot be read as revoking a link named "revoke".
  if (id !== undefined && id !== "revoke" && subresource === "revoke") {
    return {
      service: "previewLinks",
      operation: "update",
      method: "revokePreviewLink",
      routeParams: { ...routeParams, linkId: id },
    };
  }

  if (subresource !== undefined) return null;

  if (id === "revoke") {
    return {
      service: "previewLinks",
      operation: "create",
      method: "revokePreviewLinks",
      routeParams,
    };
  }

  if (!id) {
    return {
      service: "previewLinks",
      operation: "create",
      method: "mintPreviewLink",
      routeParams,
    };
  }

  return null;
}

/**
 * `POST /api/nextly/preview-url` resolves where one entry previews.
 *
 * The entry travels in the body rather than the path, because an editor
 * previews what is on screen — including values not yet saved — so there is no
 * id that identifies what is being asked about.
 *
 * Anything deeper is refused rather than folded in. A trailing segment here
 * would otherwise be ignored, and a caller who mistyped a longer path would get
 * a confident answer to a route they did not ask for.
 */
export function parsePreviewUrlRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // The entry travels in the body, so only POST can carry a request at all.
  // Matching regardless of method would hand a GET straight to the JSON-body
  // handler rather than answering method-not-allowed.
  if (httpMethod !== "POST") return null;
  if (id !== undefined || subresource !== undefined) return null;

  return {
    service: "previewUrl",
    operation: "create",
    method: "resolveEntryPreviewUrl",
    routeParams,
  };
}
