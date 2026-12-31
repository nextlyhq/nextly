/**
 * Serve a stored media item's own file from this site's own origin, at
 * `/api/media/<id>/raw`: the address that names an item by its id, whatever
 * storage keeps it, and goes on naming it when its file is replaced.
 *
 * FONTS are served to anyone, before any gate. A `@font-face` may not name
 * another host — a product rule the styling engine enforces rather than
 * suggests, on the grounds that a font URL pointing elsewhere makes every
 * visitor's browser announce its IP address to that server before a word of
 * the page is readable — and the browser asking for a font carries no
 * session, so on a locked-down install a gated font route would answer 401
 * and the page would render in a fallback face. That is only safe because it
 * is limited to `PUBLIC_SERVE_MIME_TYPES`, with the bytes checked to be a
 * font: widening that set widens what any anonymous caller can read.
 *
 * EVERY OTHER TYPE is served to exactly whoever may read the item, through
 * the media route's own read gate, as a resized copy is: on the public
 * route, a visitor while the Public role may read media. Its headers are the
 * uploads route's (`stored-file-response`), so an SVG answers here with the
 * policy that stops it running script when opened directly, as it does at
 * its `/uploads` address.
 *
 * Every refusal answers 404, the answer for an item that is not there, so
 * the route cannot be used to ask whether a private item exists.
 *
 * @module api/media-raw
 */
import { getService } from "../di";
import { copyVersionOf } from "../domains/media/copies/copy-rules";
import type { MediaFile } from "../domains/media/types";
import { NextlyError } from "../errors/nextly-error";
import type { RequestContext } from "../services/shared";
import { canonicalMimeType } from "../services/upload-validation/mime";
import {
  matchesWebFontSignature,
  WEB_FONT_MIME_TYPES,
} from "../services/upload-validation/web-fonts";
import { asLocalStorageAdapter } from "../storage/adapters/local-adapter";
import { DEFAULT_READ_MAX_BYTES } from "../storage/fetch-stored-bytes";
import { readStoredMediaBytes } from "../storage/read-stored-media";
import { getMediaStorage } from "../storage/storage";
import { isSvgMimeType } from "../storage/svg-security";

import { buildErrorResponse } from "./error-response";
import { readOrGenerateRequestId } from "./request-id";
import {
  answerWithStoredFile,
  noneMatchHits,
  servedFileHeaders,
  typeByStoredName,
} from "./stored-file-response";

/**
 * The only types this route hands to any caller, without asking whether it
 * may read media.
 *
 * Web font formats and nothing else. It is not a list of things that are
 * harmless to serve — it is the list of things a page cannot work without
 * serving, which is a much smaller question and the only one this route has an
 * answer to. Adding an entry here makes every stored object of that type world
 * readable by id.
 */
export const PUBLIC_SERVE_MIME_TYPES: ReadonlySet<string> = new Set(
  WEB_FONT_MIME_TYPES
);

/**
 * The collection whose adapter serves these bytes.
 *
 * Named rather than passed as `undefined`, because the manager resolves an
 * adapter FROM it — and an install routing media to S3 while everything else
 * stays local gets the wrong backend from an omitted argument, not a default.
 */
const MEDIA_COLLECTION = "media";

/**
 * The response for a record this route will not talk about: the one error
 * body every refusal is answered with, saying no more than "not found".
 */
function notFound(request: Request): Response {
  return buildErrorResponse(NextlyError.notFound(), {
    // The request's own id, so one request is followed through the proxy,
    // the answer and the log alike.
    requestId: readOrGenerateRequestId(request),
  });
}

/** What the route mounting this handler decides for it. */
export interface RawServeOptions {
  /**
   * Whether the caller may read media items here: the media route's own
   * read gate. Asked only of an item that is not a font, after it is found.
   */
  mayRead: () => Promise<boolean>;
  /**
   * True on the admin mount: an answer is kept by the browser alone, never
   * by a shared cache, which could hand it to someone the gate never saw.
   */
  privateCache: boolean;
}

/**
 * Serve one media item's own file: a font to anyone, any other type to
 * whoever may read the item.
 *
 * @param mediaId - The record to serve
 * @returns The bytes with their content type, a redirect to them, or 404
 */
export async function handleServeMediaBytes(
  mediaId: string,
  request: Request,
  options: RawServeOptions
): Promise<Response> {
  const mediaService = getService("mediaService");
  const context: RequestContext = {};

  let media;
  try {
    media = await mediaService.findById(mediaId, context);
  } catch (error) {
    /*
     * Only an ABSENT record becomes 404. `findById` deliberately tells a
     * missing row apart from a database that could not be reached, and folding
     * the second into the first would answer a visitor "no such font" during an
     * outage — a cache could then hold that answer long after the outage ended.
     */
    /*
     * Branded, not `instanceof`. A route handler and the shared media service
     * can be instantiated from different server bundles, and two copies of this
     * package produce two distinct classes — so the check fails for an error
     * this package raised, the absence escapes to the generic handler, and it
     * answers with a structured problem document where a present-but-private
     * row answers with a blank 404. Those two being distinguishable is the one
     * thing this route promises not to do.
     */
    if (NextlyError.isNotFound(error)) {
      return notFound(request);
    }
    throw error;
  }

  /*
   * Canonicalised before the lookup, through the same helper the validator
   * uses, because a stored row need not be spelled the way this table is.
   * Uploads store the canonical type now, but nothing rewrites rows written
   * before that: `Font/WOFF2` differs only in case, and `application/font-woff`
   * and its x- variant were what some clients sent. An exact match would refuse
   * to serve a font this product has served for as long as it has existed.
   */
  const servedType = canonicalMimeType(media.mimeType);
  if (!PUBLIC_SERVE_MIME_TYPES.has(servedType)) {
    // Any other type is read as the item is, and refused as if absent.
    if (!(await options.mayRead())) return notFound(request);
    return await serveOriginal(media, request, options);
  }

  /*
   * The media collection's ADAPTER, not the manager that routes to it. The
   * manager implements no `read` at all, so handing it over takes the URL
   * fallback every time — and its `getPublicUrl` needs the collection to pick
   * an adapter, so called without one it answers from the local default and
   * produces a relative path that `safeFetch` refuses. Every backend fails,
   * including the local one this route was supposed to work on first.
   */
  /*
   * Bounded by the object, never by configuration.
   *
   * The row's recorded size is what every write path stores — the media
   * services record the length of the bytes they actually wrote — so for any
   * object this product accepted it IS the object's size, and reading up to it
   * is reading the whole file.
   *
   * `DEFAULT_READ_MAX_BYTES` is the floor beneath it, covering rows written
   * before the stored size was taken from the validated bytes: those can
   * record less than they point at, and a bound trusting one would refuse the
   * file it describes.
   *
   * The configured upload cap is deliberately NOT an input. It states what may
   * be written next, so including it let a later change to that setting shrink
   * the bound and strand an object already stored — the failure this route has
   * no way to explain and no way to recover from. Leaving it out is what makes
   * the bound depend on nothing an administrator can lower, and it costs
   * nothing: a font accepted under a raised cap is recorded at its true length,
   * which the first term already covers.
   */
  const bytes = await readStoredMediaBytes(
    getMediaStorage().getAdapterForCollection(MEDIA_COLLECTION),
    media.filename,
    Math.max(DEFAULT_READ_MAX_BYTES, media.size)
  );
  // The row outlived its object. Same answer as a row that never existed,
  // because from outside they are the same thing: there is no font here.
  if (bytes === null) return notFound(request);

  /*
   * THE BYTES DECIDE, at serve time, not only at upload time.
   *
   * This route makes a stored MIME type confer anonymous access, and that
   * metadata was not always trustworthy: the published server action reaches
   * the legacy service, which persisted whatever type a client sent without
   * comparing it to the content. So an installation upgrading into this feature
   * can already hold a row labelled `font/woff2` carrying anything at all, and
   * the upload-side signature check does not reach back and rewrite it.
   *
   * Checked here rather than migrated, because the bytes are already in hand
   * and the comparison is four of them — a migration would have to be run,
   * would have to be run everywhere, and would still leave this route trusting
   * a label. Refused as 404 rather than an error, for the same reason the type
   * gate above is: the route says nothing about objects it will not serve.
   */
  if (!matchesWebFontSignature(bytes, servedType)) {
    return notFound(request);
  }

  /*
   * Cached as any item's own file is: a font's file can be replaced under the
   * same id, so only an address naming the current file's version is kept
   * for a year, and any other is revalidated by the version as its
   * validator. A stored key is written once (every adapter puts a fresh UUID
   * or random suffix in it, or refuses a key that exists), so new bytes always
   * mean a new version.
   *
   * Always `public`, on the admin mount too: this branch answers before any
   * gate, to anyone, so there is no reader a shared cache could hand it to
   * that the route would have refused. It is reached only by a row of the
   * media library (`mediaService`, read through the `media` adapter); a
   * private file is kept in its own store with no media row, so it never
   * comes here.
   */
  const tag = `"${copyVersionOf(media.filename)}"`;
  const headers = new Headers({
    // The CANONICAL type, so a row stored under a legacy spelling is served
    // under the name a browser expects.
    "Content-Type": servedType,
    "Cache-Control": rawCacheControl(media, request, false),
    ETag: tag,
    /*
     * The type is already one of two known font types, so there is nothing
     * for a browser to guess at — but a route that serves stored bytes should
     * say so regardless, because the header stops being redundant the moment
     * the set above changes.
     */
    "X-Content-Type-Options": "nosniff",
  });
  // Answered after the bytes are read and checked, so a revalidation is told
  // "not modified" exactly where a full request would be served the font.
  const unchanged = notModifiedAnswer(request, tag, headers);
  if (unchanged !== null) return unchanged;
  headers.set("Content-Length", String(bytes.byteLength));
  return new Response(new Uint8Array(bytes), { status: 200, headers });
}

/**
 * The answer to a client whose copy carries the file's current validator
 * (`tag`): "not modified", with the headers a full answer would carry but
 * its type, or `null` when the client must be sent the file.
 */
function notModifiedAnswer(
  request: Request,
  tag: string,
  headers: Headers
): Response | null {
  const noneMatch = request.headers.get("if-none-match");
  if (noneMatch === null || !noneMatchHits(noneMatch, tag)) return null;
  headers.delete("Content-Type");
  return new Response(null, { status: 304, headers });
}

/**
 * How an answer naming an item by id may be kept. The address goes on
 * naming the item after its file is replaced, so it is revalidated on every
 * use, by its validator; only an address carrying the current file's version
 * (`?v=`, as a copy's address does) is kept for a year, since a replaced
 * file gets a new version and so a new address.
 */
function rawCacheControl(
  media: Pick<MediaFile, "filename">,
  request: Request,
  privateCache: boolean
): string {
  const scope = privateCache ? "private" : "public";
  const asked = new URL(request.url).searchParams.get("v");
  return asked === copyVersionOf(media.filename)
    ? `${scope}, max-age=31536000, immutable`
    : `${scope}, no-cache`;
}

/**
 * Serve an item's own file, of a type other than a font, once the caller
 * may read it.
 *
 * - On local disk, the file is answered as the uploads route answers it
 *   (one implementation: type, security headers, validator, ranges), with
 *   the caching an id's address needs.
 * - In cloud storage, an SVG is read through and answered here, so it
 *   carries the policy this site sets for it on this site's origin. Any
 *   other type is redirected to the item's own address, where its host
 *   serves it whole or in ranges, as a copy that cannot be made is.
 */
async function serveOriginal(
  media: MediaFile,
  request: Request,
  options: RawServeOptions
): Promise<Response> {
  const adapter = getMediaStorage().getAdapterForCollection(MEDIA_COLLECTION);
  const cacheControl = rawCacheControl(media, request, options.privateCache);
  const local = asLocalStorageAdapter(adapter);
  if (local) {
    const file = await local.openForServing(media.filename);
    if (file === null) return notFound(request);
    return await answerWithStoredFile(request, media.filename, file, {
      withBody: true,
      cacheControl,
    });
  }

  // A cloud key need not end in the type's extension (a storage that
  // chooses its own keys may give them none), so the stored row's type stands
  // where the name says nothing.
  const type = typeByStoredName(media.filename) ?? media.mimeType;
  if (!isSvgMimeType(canonicalMimeType(type))) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: media.url,
        // Not kept: the item's address changes when its file is replaced.
        "Cache-Control": "no-store",
      },
    });
  }

  // The file's version is its validator: a replaced file has a new key, so
  // a client holding the current one is answered without a read.
  const tag = `"${copyVersionOf(media.filename)}"`;
  const headers = servedFileHeaders(type);
  headers.set("ETag", tag);
  headers.set("Cache-Control", cacheControl);
  const unchanged = notModifiedAnswer(request, tag, headers);
  if (unchanged !== null) return unchanged;
  // Bounded by the object, as a font's read is (see above).
  const bytes = await readStoredMediaBytes(
    adapter,
    media.filename,
    Math.max(DEFAULT_READ_MAX_BYTES, media.size)
  );
  if (bytes === null) return notFound(request);
  headers.set("Content-Length", String(bytes.byteLength));
  return new Response(new Uint8Array(bytes), { status: 200, headers });
}
