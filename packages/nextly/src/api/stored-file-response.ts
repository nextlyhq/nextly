/**
 * The answer to a request for a stored media file's own bytes: its type, the
 * headers that say how a browser may treat it, and the bytes, whole or in a
 * span.
 *
 * ONE implementation for every address that hands out a stored file from
 * this server: the uploads route (`/uploads/...`) and the media route's
 * `/api/media/<id>/raw`. A file answers at both with the same type and the
 * same security headers, because both ask this module, so the two cannot
 * drift. An SVG above all: opened directly it is a document a browser runs
 * script in, and the policy that forbids it is set here and nowhere else.
 *
 * @module api/stored-file-response
 */
import { genericPublicMessage } from "../errors/error-codes";
import { NextlyError } from "../errors/nextly-error";
import {
  acceptedMimeFromFilename,
  canonicalMimeType,
  DEFAULT_ALLOWED_MIME_TYPES,
} from "../services/upload-validation/mime";
import { isGeneratedStorageKey } from "../storage/adapters/base-adapter";
import type { OpenedStoredFile } from "../storage/adapters/local-adapter";
import { getSvgSecurityHeaders, isSvgMimeType } from "../storage/svg-security";

import { buildErrorResponse } from "./error-response";
import { readOrGenerateRequestId } from "./request-id";

// ============================================================
// Content type
// ============================================================

/** How a stored file is labelled: its type, and whether it downloads rather than displays. */
interface ServedType {
  contentType: string;
  attachment: boolean;
}

/**
 * The type a file is served as: one of the formats an upload is accepted as
 * by default, or else a download of unknown type, so a browser never renders
 * bytes this server cannot vouch for (an install can accept more types, and
 * a row stored before uploads were checked can name any).
 *
 * @param type - The file's type, by its name or its stored row, if known
 */
function servedTypeOf(type: string | undefined): ServedType {
  const canonical = type === undefined ? undefined : canonicalMimeType(type);
  return canonical !== undefined &&
    DEFAULT_ALLOWED_MIME_TYPES.includes(canonical)
    ? { contentType: canonical, attachment: false }
    : { contentType: "application/octet-stream", attachment: true };
}

/**
 * The type a stored file's name says it is, as Next.js serves a static file,
 * or `undefined` for a name no accepted format ends with. The name is
 * resolved by `acceptedMimeFromFilename`, the same resolver an upload is
 * validated with, so a file is served as the type it was accepted as.
 *
 * @param storedPath - The stored path, whose file name decides
 */
export function typeByStoredName(storedPath: string): string | undefined {
  return acceptedMimeFromFilename(
    storedPath.slice(storedPath.lastIndexOf("/") + 1)
  );
}

/**
 * The headers that say what a stored file is and how a browser may treat
 * it, at every address that serves it. `nosniff` on all of them, so a
 * browser takes the stated type rather than guessing one from the bytes; and
 * an SVG, which a browser runs scripts in when it is opened directly, gets
 * the policy that forbids them (`getSvgSecurityHeaders`). Neither stops an
 * `<img>` or a CSS background drawing the file.
 *
 * @param type - The file's type, by its name or its stored row, if known
 */
export function servedFileHeaders(type: string | undefined): Headers {
  const served = servedTypeOf(type);
  const headers = new Headers({
    "Content-Type": served.contentType,
    "X-Content-Type-Options": "nosniff",
  });
  if (isSvgMimeType(served.contentType)) {
    for (const [name, value] of Object.entries(getSvgSecurityHeaders())) {
      headers.set(name, value);
    }
  }
  if (served.attachment) headers.set("Content-Disposition", "attachment");
  return headers;
}

// ============================================================
// Caching
// ============================================================

/**
 * A generated key names bytes written once (see `isGeneratedStorageKey`),
 * so a year and `immutable` is true of it. Anything else in the folder can
 * change under the same name, so it is revalidated on every use.
 */
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "public, max-age=0, must-revalidate";

/**
 * A validator from the descriptor's own size and modification time, as
 * Next.js's static serving builds one. Strong rather than weak, because a
 * range request may only be resumed against a strong validator.
 */
function entityTag(file: OpenedStoredFile): string {
  return `"${file.size.toString(16)}-${Math.floor(file.modified.getTime()).toString(16)}"`;
}

/** Whether an `If-None-Match` list names this tag (or is `*`). */
export function noneMatchHits(header: string, tag: string): boolean {
  return header
    .split(",")
    .map(part => part.trim().replace(/^W\//, ""))
    .some(part => part === "*" || part === tag);
}

/**
 * Whether the client's copy is current, by `If-None-Match` when it sent one
 * and by `If-Modified-Since` only when it did not, as HTTP orders them.
 */
function notModified(request: Request, tag: string, modified: Date): boolean {
  const noneMatch = request.headers.get("if-none-match");
  if (noneMatch !== null) return noneMatchHits(noneMatch, tag);
  const since = Date.parse(request.headers.get("if-modified-since") ?? "");
  if (Number.isNaN(since)) return false;
  // HTTP dates carry whole seconds, so the file's time is compared at that grain.
  return Math.floor(modified.getTime() / 1000) <= Math.floor(since / 1000);
}

// ============================================================
// Ranges
// ============================================================

/** The answer to a `Range` header: a span to send, a span that cannot be sent, or the whole file. */
type RangeAnswer =
  | { kind: "whole" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

/**
 * Read a `Range` header against a file of `size` bytes.
 *
 * One span is honoured, in any of its three spellings: `bytes=0-99`,
 * `bytes=100-` and the suffix `bytes=-100`. Media players ask for one span at
 * a time. A header asking for several, or one that does not parse, is
 * answered with the whole file, which HTTP permits for any range request.
 * A span starting past the end is the one refusal, 416.
 */
function readRange(header: string | null, size: number): RangeAnswer {
  if (header === null) return { kind: "whole" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { kind: "whole" };
  const [, from, to] = match;
  if (from === "" && to === "") return { kind: "whole" };

  if (from === "") {
    const suffix = Number(to);
    if (suffix === 0) return { kind: "unsatisfiable" };
    if (size === 0) return { kind: "unsatisfiable" };
    return {
      kind: "partial",
      start: Math.max(0, size - suffix),
      end: size - 1,
    };
  }

  const start = Number(from);
  if (start >= size) return { kind: "unsatisfiable" };
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (end < start) return { kind: "whole" };
  return { kind: "partial", start, end };
}

/**
 * Whether a range request may be answered with a range: always without
 * `If-Range`, and with it only while the client's validator still names
 * this file, so a resumed download never splices two versions together.
 */
function rangeStillApplies(
  request: Request,
  tag: string,
  modified: Date
): boolean {
  const ifRange = request.headers.get("if-range");
  if (ifRange === null) return true;
  if (ifRange.startsWith('"')) return ifRange === tag;
  const date = Date.parse(ifRange);
  return (
    !Number.isNaN(date) &&
    Math.floor(modified.getTime() / 1000) === Math.floor(date / 1000)
  );
}

// ============================================================
// Responses
// ============================================================

/**
 * The headers every answer about a found file carries, 304 included: what
 * the file is ({@link servedFileHeaders}), and how a copy of it is kept.
 */
function fileHeaders(
  storedPath: string,
  file: OpenedStoredFile,
  tag: string,
  cacheControl: string | undefined
): Headers {
  const headers = servedFileHeaders(typeByStoredName(storedPath));
  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", tag);
  headers.set("Last-Modified", file.modified.toUTCString());
  headers.set(
    "Cache-Control",
    cacheControl ?? (isGeneratedStorageKey(storedPath) ? IMMUTABLE : REVALIDATE)
  );
  return headers;
}

/**
 * The bytes from `start` to `end` inclusive, read from the open descriptor
 * as the client takes them, and the descriptor closed when the last one is
 * sent or the client goes away. Memory holds one chunk at a time, whatever
 * the file's size.
 */
function bodyStream(
  file: OpenedStoredFile,
  start: number,
  end: number
): ReadableStream<Uint8Array> {
  const stream = file.handle.createReadStream({ start, end, autoClose: true });
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on("data", (chunk: Buffer | string) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        controller.enqueue(new Uint8Array(bytes));
        // Paused until the client asks for more, so a slow reader is not
        // fed the file faster than it can take it.
        if ((controller.desiredSize ?? 0) <= 0) stream.pause();
      });
      stream.once("end", () => controller.close());
      stream.once("error", error => controller.error(error));
    },
    pull() {
      stream.resume();
    },
    cancel() {
      stream.destroy();
    },
  });
}

/** The span a range answer sends, the whole file when it names none. */
function spanOf(
  range: RangeAnswer,
  size: number
): { start: number; end: number; partial: boolean } {
  return range.kind === "partial"
    ? { start: range.start, end: range.end, partial: true }
    : { start: 0, end: size - 1, partial: false };
}

/** Close the file and answer with headers only. */
async function headersOnly(
  file: OpenedStoredFile,
  status: number,
  headers: Headers
): Promise<Response> {
  await file.handle.close();
  return new Response(null, { status, headers });
}

/**
 * The refusal of a span past the end of the file: the canonical error, with
 * the `Content-Range` HTTP requires, which states the file's size so the
 * client can ask again for a span that exists. The file opened to learn that
 * size is closed first, since nothing is read from it.
 */
async function rangeNotSatisfiable(
  request: Request,
  file: OpenedStoredFile
): Promise<Response> {
  await file.handle.close();
  const response = buildErrorResponse(
    new NextlyError({
      code: "RANGE_NOT_SATISFIABLE",
      publicMessage: genericPublicMessage("RANGE_NOT_SATISFIABLE"),
    }),
    { requestId: readOrGenerateRequestId(request) }
  );
  response.headers.set("Content-Range", `bytes */${file.size}`);
  response.headers.set("Accept-Ranges", "bytes");
  return response;
}

/** How an answer about an opened file is sent. */
export interface StoredFileAnswerOptions {
  /** False for HEAD, which states the headers and sends nothing. */
  withBody: boolean;
  /**
   * How a copy may be kept, where the address decides it rather than the
   * stored key: an address that names an item by id goes on answering
   * after the item's file is replaced, so its answer is not kept as if it
   * could not change.
   */
  cacheControl?: string;
}

/**
 * Answer a request for an opened file: 304 for a current copy, 416 for a
 * span past its end, otherwise the file or the asked-for span of it.
 *
 * @param storedPath - The file's stored path, whose name decides its type
 */
export async function answerWithStoredFile(
  request: Request,
  storedPath: string,
  file: OpenedStoredFile,
  options: StoredFileAnswerOptions
): Promise<Response> {
  const tag = entityTag(file);
  const headers = fileHeaders(storedPath, file, tag, options.cacheControl);

  if (notModified(request, tag, file.modified)) {
    headers.delete("Content-Type");
    return headersOnly(file, 304, headers);
  }

  const range: RangeAnswer = rangeStillApplies(request, tag, file.modified)
    ? readRange(request.headers.get("range"), file.size)
    : { kind: "whole" };
  if (range.kind === "unsatisfiable") {
    return rangeNotSatisfiable(request, file);
  }

  const { start, end, partial } = spanOf(range, file.size);
  headers.set("Content-Length", String(Math.max(0, end - start + 1)));
  if (partial) {
    headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
  }
  const status = partial ? 206 : 200;

  // An empty file, or a HEAD request: the headers say everything.
  if (!options.withBody || file.size === 0) {
    return headersOnly(file, status, headers);
  }
  return new Response(bodyStream(file, start, end), { status, headers });
}
