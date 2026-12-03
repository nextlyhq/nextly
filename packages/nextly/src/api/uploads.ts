/**
 * Serve files stored by the local disk adapter, at the URLs it hands out.
 *
 * The local adapter writes into `.nextly/uploads`, outside `public/`, and
 * gives each file a URL under `/uploads`. Next.js has no static file there,
 * so every request for one reaches this route, mounted at the adapter's URL
 * as a catch-all. A site whose files are still in `public/uploads` (not yet
 * moved by `nextly media move-uploads`) has those served by Next.js as
 * static files, which it checks before any route, and the rest here.
 *
 * ```typescript
 * // src/app/uploads/[...path]/route.ts
 * import { createUploadsHandlers } from "nextly/api/uploads";
 *
 * import nextlyConfig from "@nextly-config";
 *
 * const handlers = createUploadsHandlers({ config: nextlyConfig });
 *
 * export const GET = handlers.GET;
 * export const HEAD = handlers.HEAD;
 * ```
 *
 * It serves ONLY from a local adapter Nextly is configured with, and only
 * below that adapter's `baseUrl`. With S3, Vercel Blob or UploadThing storing
 * media, every request here is 404: those files have their own URLs on their
 * own hosts and never pass through this route.
 *
 * A file is served to whoever may read the media library, asked as the media
 * route asks it for an item's own file (`/api/media/<id>/raw`):
 * - while the Public role reads media, to anyone, kept by any cache as long
 *   as its key allows;
 * - otherwise to a caller whose credential (an API key, or a session where
 *   one reaches this path) may read media, kept by nobody (`private,
 *   no-store`), so a shared cache never hands a gated file to someone this
 *   route would refuse;
 * - otherwise not at all: 404, the answer for a file that is not there.
 * It is mounted outside `/admin` on purpose: the admin's session cookie is
 * scoped to `/admin`, and public assets should neither carry it nor share
 * the admin API's rate limits.
 *
 * @module api/uploads
 */
import { isErrorResponse, requirePermission } from "../auth/middleware";
import { visitorReadsSystemResource } from "../auth/resource-readable";
import type { SanitizedNextlyConfig } from "../collections/config/define-config";
import { SYSTEM_READ_POLICY } from "../domains/auth/system-write-policy";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly, getNextly } from "../init";
import {
  asLocalStorageAdapter,
  markLocalUploadsRouteLoaded,
  type LocalStorageAdapter,
} from "../storage/adapters/local-adapter";
import { getMediaStorage } from "../storage/storage";

import { buildErrorResponse } from "./error-response";
import { readOrGenerateRequestId } from "./request-id";
import { answerWithStoredFile } from "./stored-file-response";
import { withErrorHandler } from "./with-error-handler";

// ============================================================
// Types
// ============================================================

/** Options for {@link createUploadsHandlers}. */
export interface UploadsHandlerOptions {
  /**
   * The Nextly config. Passed so the storage this route reads from is set
   * up on a worker the instrumentation hook did not start.
   */
  config?: SanitizedNextlyConfig;
}

// ============================================================
// Responses
// ============================================================

/**
 * The one answer for every file this route will not send, kept by nobody:
 * a refusal can turn into a file once the caller may read it.
 */
function notFound(request: Request): Response {
  const response = buildErrorResponse(NextlyError.notFound(), {
    requestId: readOrGenerateRequestId(request),
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** How a file is kept by those it is sent to: by any cache, or by none. */
const KEPT_BY_NOBODY = "private, no-store";

/**
 * Who may be sent the files below this route, as the media route decides it
 * for an item's own file: `"anyone"` while the Public role reads media, a
 * caller whose credential may read media (`"caller"`), or nobody (`null`).
 * The visitor is asked first, so a public file's answer is the same for
 * everyone and any cache may keep it.
 */
async function readerOf(request: Request): Promise<"anyone" | "caller" | null> {
  const resource = SYSTEM_READ_POLICY.media.read.resource;
  if (await visitorReadsSystemResource(resource)) return "anyone";
  const auth = await requirePermission(request, "read", resource);
  return isErrorResponse(auth) ? null : "caller";
}

/**
 * The local adapter whose `baseUrl` a request path is under, and the stored
 * path it names; or null when no local adapter answers it.
 *
 * Asked of the media collection's adapter, which every upload is written
 * through, and of any local storage plugin besides it. Only a LOCAL one is
 * asked: a cloud adapter's files are not on this disk, and its URLs never
 * name this server.
 *
 * When two adapters' URLs nest (media at `/uploads`, another at
 * `/uploads/documents`), a path under both belongs to the one with the
 * LONGER `baseUrl`: that is the adapter that handed the URL out, and the
 * shorter prefix would look for the file in the wrong folder. So every
 * candidate is asked, not just the first that matches.
 */
function findStoredPath(
  urlPath: string
): { adapter: LocalStorageAdapter; storedPath: string } | null {
  const storage = getMediaStorage();
  const candidates = [
    storage.getAdapterForCollection("media"),
    ...storage.getPlugins().map(plugin => plugin.adapter),
  ];
  let best: { adapter: LocalStorageAdapter; storedPath: string } | null = null;
  for (const candidate of candidates) {
    const adapter = asLocalStorageAdapter(candidate);
    const storedPath = adapter?.storedPathForUrl(urlPath) ?? null;
    if (!adapter || storedPath === null) continue;
    if (
      best === null ||
      adapter.getBaseUrl().length > best.adapter.getBaseUrl().length
    ) {
      best = { adapter, storedPath };
    }
  }
  return best;
}

/**
 * Answer one request for a stored file.
 *
 * @param request - The incoming request; its path decides the file
 * @param withBody - False for HEAD, which states the headers and sends nothing
 */
async function serveStoredFile(
  request: Request,
  withBody: boolean
): Promise<Response> {
  const urlPath = new URL(request.url).pathname;
  if (findStoredPath(urlPath) === null) return notFound(request);
  // Asked before the file is opened: who may read it decides whether it is
  // looked for at all.
  const reader = await readerOf(request);
  if (reader === null) return notFound(request);
  const answer = await answerForStoredAddress(request, urlPath, {
    withBody,
    ...(reader === "caller" ? { cacheControl: KEPT_BY_NOBODY } : {}),
  });
  return answer ?? notFound(request);
}

/**
 * Whether a local storage gives out addresses like `urlPath` (it is under
 * one's `baseUrl`), whether or not a file is there: the same lookup every
 * answer here starts from.
 *
 * @experimental
 */
export function isStoredAddress(urlPath: string): boolean {
  return findStoredPath(urlPath) !== null;
}

/**
 * Answer with the local file a stored address names (`/uploads/<key>`), or
 * null when no local storage holds a file there. The one way a stored local
 * file is found and sent, for the uploads route and for any route that has
 * already decided the caller may read it (the admin's gated mount).
 *
 * @param urlPath - The address the file was given, percent-encoded as a URL path
 * @experimental
 */
export async function answerForStoredAddress(
  request: Request,
  urlPath: string,
  options: { withBody: boolean; cacheControl?: string }
): Promise<Response | null> {
  const found = findStoredPath(urlPath);
  if (found === null) return null;
  const file = await found.adapter.openForServing(found.storedPath);
  if (file === null) return null;
  return answerWithStoredFile(request, found.storedPath, file, options);
}

// ============================================================
// Handlers
// ============================================================

/**
 * Create the GET and HEAD handlers for the route that serves local uploads.
 *
 * Creating them also records that this server has the route, which is what
 * stops a production upload being warned about as unserved.
 *
 * @param options - The Nextly config, for a worker the instrumentation hook did not start
 */
export function createUploadsHandlers(options: UploadsHandlerOptions = {}) {
  markLocalUploadsRouteLoaded();
  const { config } = options;

  async function ensureStorage(): Promise<void> {
    // Storage is set up as Nextly starts; on a worker it has not started on,
    // the config passed here starts it.
    if (config) await getNextly({ config });
    else await getCachedNextly();
  }

  return {
    GET: withErrorHandler(async (request: Request): Promise<Response> => {
      await ensureStorage();
      return serveStoredFile(request, true);
    }),
    HEAD: withErrorHandler(async (request: Request): Promise<Response> => {
      await ensureStorage();
      return serveStoredFile(request, false);
    }),
  };
}
