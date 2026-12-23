/**
 * The file routes of a collection with `files`, and local file links.
 */

import type { ParsedRoute } from "./parsed-route";

// ============================================================================
// File Routes Parser
// ============================================================================

/**
 * The file routes of a collection with `files` (@experimental):
 *
 *   POST /files/:slug/uploads               → startFileUpload
 *   POST /files/:slug/uploads/:id/complete  → completeFileUpload
 *   GET  /files/:slug/:id/download          → downloadFile
 *   PUT  /files/local/:token                → receiveLocalFile
 *   GET  /files/local/:token                → sendLocalFile
 *
 * Exact paths only: anything longer or of another method is no route, so a
 * mistyped path 404s rather than being taken for a near one. The handler owns
 * its authentication, which judges staff and signed-in people alike. The two
 * `local` routes are the ends of the local disk's signed private-file links,
 * judged by their token alone; neither shape is one a collection's own routes
 * take, so a collection named `local` keeps all of its routes.
 */
export function parseFileRoutes(
  slug: string | undefined,
  subresource: string | undefined,
  uploadId: string | undefined,
  rest: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!slug || subresource === undefined) return null;
  const localLink = parseLocalFileLink(
    slug,
    subresource,
    uploadId,
    rest,
    httpMethod,
    routeParams
  );
  if (localLink !== null) return localLink;
  if (httpMethod === "GET") {
    return uploadId === "download" && rest.length === 0
      ? {
          service: "files",
          operation: "single",
          method: "downloadFile",
          routeParams: { ...routeParams, slug, fileId: subresource },
        }
      : null;
  }
  if (httpMethod !== "POST" || subresource !== "uploads") return null;
  if (uploadId === undefined && rest.length === 0) {
    return {
      service: "files",
      operation: "create",
      method: "startFileUpload",
      routeParams: { ...routeParams, slug },
    };
  }
  if (uploadId !== undefined && rest.length === 1 && rest[0] === "complete") {
    return {
      service: "files",
      operation: "update",
      method: "completeFileUpload",
      routeParams: { ...routeParams, slug, uploadId },
    };
  }
  return null;
}

/**
 * A signed link of the local disk's private store: `PUT` sends a file's
 * bytes, `GET` fetches them, both at `/files/local/:token` exactly.
 */
function parseLocalFileLink(
  slug: string,
  token: string,
  next: string | undefined,
  rest: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (slug !== "local" || next !== undefined || rest.length > 0) return null;
  if (httpMethod === "PUT") {
    return {
      service: "files",
      operation: "update",
      method: "receiveLocalFile",
      routeParams: { ...routeParams, token },
    };
  }
  if (httpMethod === "GET") {
    return {
      service: "files",
      operation: "single",
      method: "sendLocalFile",
      routeParams: { ...routeParams, token },
    };
  }
  return null;
}
