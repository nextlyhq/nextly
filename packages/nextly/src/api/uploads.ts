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
 * below that adapter's `baseUrl`. With S3, Vercel Blob or another cloud storage storing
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
import {
  isErrorResponse,
  requireCollectionAccess,
  requirePermission,
} from "../auth/middleware";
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
import { getMediaStorage, type MediaStorage } from "../storage/storage";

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
 * The one answer for every stored file not sent, here and at the admin's
 * file route: 404, as if absent, and kept by nobody, since a refusal can
 * turn into a file once the caller may read it.
 *
 * @experimental
 */
export function storedFileRefusal(request: Request): Response {
  const response = buildErrorResponse(NextlyError.notFound(), {
    requestId: readOrGenerateRequestId(request),
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** How a file is kept by those it is sent to: by any cache, or by none. */
const KEPT_BY_NOBODY = "private, no-store";

/** Who may be sent a file: anyone, the request's caller alone, or nobody. */
type Reader = "anyone" | "caller" | null;

/**
 * Who may read one collection's files: `"anyone"` while a visitor may read
 * it, a caller whose credential may (`"caller"`), or nobody (`null`). The
 * media library is asked as the media route asks it for an item's own file;
 * any other collection by its own gate, as its entry routes ask it. The
 * visitor is asked first, so a public file's answer is the same for everyone
 * and any cache may keep it.
 */
async function readerOfCollection(
  request: Request,
  slug: string
): Promise<Reader> {
  if (slug === SYSTEM_READ_POLICY.media.read.resource) {
    if (await visitorReadsSystemResource(slug)) return "anyone";
    const auth = await requirePermission(request, "read", slug);
    return isErrorResponse(auth) ? null : "caller";
  }
  // The same gate asked of a request carrying no credential: the visitor's
  // answer, `null` when the Public role (and the collection's rule) admit it.
  const asVisitor = await requireCollectionAccess(
    new Request(request.url),
    "read",
    slug,
    { method: "GET", params: {}, admitsVisitor: true }
  );
  if (asVisitor === null) return "anyone";
  const auth = await requireCollectionAccess(request, "read", slug);
  return isErrorResponse(auth) ? null : "caller";
}

/**
 * Who may be sent a file that can belong to any of `collections`: whoever
 * may read every one of them, so an address is never answered wider than its
 * narrowest grant. None is nobody.
 *
 * @experimental
 */
export async function readerOfCollections(
  request: Request,
  collections: readonly string[]
): Promise<Reader> {
  if (collections.length === 0) return null;
  let reader: Reader = "anyone";
  for (const slug of collections) {
    const one = await readerOfCollection(request, slug);
    if (one === null) return null;
    if (one === "caller") reader = "caller";
  }
  return reader;
}

/** A collection's configured prefix as a folder (`docs/`), or "" for none. */
function prefixFolder(storage: MediaStorage, slug: string): string {
  const prefix = storage.getCollectionConfig(slug)?.prefix?.replace(/^\/+/, "");
  return prefix ? prefix.replace(/\/*$/, "/") : "";
}

/**
 * The collections whose files `adapter` keeps that `storedPath` can belong
 * to. Asked of the storage's routing alone, never of the database:
 * - every collection routed to `adapter` (the media library when it is the
 *   one media is stored in);
 * - narrowed to those whose `prefix` is the longest one `storedPath` starts
 *   with, or, when none does, to those without a prefix;
 * - all of them when that leaves none, so a reader must read each.
 */
function collectionsHolding(
  storage: MediaStorage,
  adapter: LocalStorageAdapter,
  storedPath: string
): string[] {
  const slugs = new Set<string>([SYSTEM_READ_POLICY.media.read.resource]);
  for (const plugin of storage.getPlugins()) {
    for (const slug of Object.keys(plugin.collections)) slugs.add(slug);
  }
  const routed = [...slugs].filter(
    slug => asLocalStorageAdapter(storage.getAdapterOrNull(slug)) === adapter
  );
  const prefixed = routed.filter(slug => {
    const folder = prefixFolder(storage, slug);
    return folder !== "" && storedPath.startsWith(folder);
  });
  if (prefixed.length > 0) {
    const longest = Math.max(
      ...prefixed.map(slug => prefixFolder(storage, slug).length)
    );
    return prefixed.filter(
      slug => prefixFolder(storage, slug).length === longest
    );
  }
  const unprefixed = routed.filter(slug => prefixFolder(storage, slug) === "");
  return unprefixed.length > 0 ? unprefixed : routed;
}

/**
 * The collections a stored address can belong to, or null when no local
 * storage gives out addresses like it (a public image of the site's own).
 * The ONE answer to that question, for the uploads route and the admin's
 * file route alike: a reader must read each collection it names.
 *
 * @param urlPath - The address, percent-encoded as a URL path
 * @experimental
 */
export function collectionsOfAddress(urlPath: string): string[] | null {
  const found = findStoredPath(urlPath);
  return found === null
    ? null
    : collectionsHolding(getMediaStorage(), found.adapter, found.storedPath);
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
    // Judged and opened by the one canonical key the address names, so a
    // path spelled to look like another folder's is judged as the file it
    // opens.
    const decoded = adapter?.storedPathForUrl(urlPath) ?? null;
    const storedPath =
      decoded === null ? null : (adapter?.canonicalKey(decoded) ?? null);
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
  const collections = collectionsOfAddress(urlPath);
  if (collections === null) return storedFileRefusal(request);
  // Asked before the file is opened: who may read it decides whether it is
  // looked for at all.
  const reader = await readerOfCollections(request, collections);
  if (reader === null) return storedFileRefusal(request);
  const answer = await answerForStoredAddress(request, urlPath, {
    withBody,
    ...(reader === "caller" ? { cacheControl: KEPT_BY_NOBODY } : {}),
  });
  return answer ?? storedFileRefusal(request);
}

/**
 * Answer with the local file a stored address names (`/uploads/<key>`), or
 * null when no local storage holds a file there. The one way a stored local
 * file is found and sent, for the uploads route and for any route that has
 * already decided the caller may read it (the admin's gated mount).
 *
 * @param urlPath - The address the file was given, percent-encoded as a URL path
 * @param options.cacheControl - How a copy may be kept: a fixed value, or one
 *   decided by the stored path the address opens, so a rule about the key is
 *   judged on the file actually sent rather than on how the address is spelled
 * @experimental
 */
export async function answerForStoredAddress(
  request: Request,
  urlPath: string,
  options: {
    withBody: boolean;
    cacheControl?: string | ((storedPath: string) => string);
  }
): Promise<Response | null> {
  const found = findStoredPath(urlPath);
  if (found === null) return null;
  const file = await found.adapter.openForServing(found.storedPath);
  if (file === null) return null;
  const { cacheControl } = options;
  return answerWithStoredFile(request, found.storedPath, file, {
    withBody: options.withBody,
    cacheControl:
      typeof cacheControl === "function"
        ? cacheControl(found.storedPath)
        : cacheControl,
  });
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
