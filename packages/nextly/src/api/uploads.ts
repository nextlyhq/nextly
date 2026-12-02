/**
 * Serve files stored by the local disk adapter, at the URLs it hands out.
 *
 * The local adapter writes into `public/uploads` and gives each file a URL
 * under `/uploads`, which Next.js serves as a static file. But `next start`
 * reads `public/` ONCE, when it starts, and serves only the files that were
 * there: a file uploaded afterwards answers 404 until the server restarts.
 * `next dev` reads the folder on every request, which is why the gap shows
 * only in production.
 *
 * Mounted at the adapter's URL as a catch-all route, this answers exactly the
 * requests Next.js has no static file for, since Next.js checks `public/`
 * before any dynamic route. So a file present at start is still served by
 * Next.js, and one uploaded since is served here, at the same URL.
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
 * Uploaded media is public, as it is when Next.js serves it, so this asks for
 * no session. It is mounted outside `/admin` on purpose: the admin's session
 * cookie is scoped to `/admin`, and public assets should neither carry it nor
 * share the admin API's rate limits.
 *
 * @module api/uploads
 */
import type { SanitizedNextlyConfig } from "../collections/config/define-config";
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

/** The one answer for every file this route will not send. */
function notFound(request: Request): Response {
  return buildErrorResponse(NextlyError.notFound(), {
    requestId: readOrGenerateRequestId(request),
  });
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
  const found = findStoredPath(new URL(request.url).pathname);
  if (found === null) return notFound(request);
  const file = await found.adapter.openForServing(found.storedPath);
  if (file === null) return notFound(request);
  return answerWithStoredFile(request, found.storedPath, file, { withBody });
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
