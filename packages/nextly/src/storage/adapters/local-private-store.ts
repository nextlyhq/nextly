/**
 * Private files on the local disk: a collection's files kept in a folder no
 * public address serves, reached only through Nextly.
 *
 * The folder is `.nextly/private` below the app's root, beside `public/` and
 * never inside it, so Next.js never serves what it holds. Keys are the
 * private-file keys (`files/<collection>/<uuid>`), each resolved inside the
 * folder and refused when it would leave it.
 *
 * The private calls a bucket answers with a pre-signed link are answered here
 * with a link to one Nextly route, `/admin/api/files/local/<token>`: `PUT` to
 * send a file's bytes, `GET` to fetch them. The token is an HMAC-SHA256, under
 * a key derived from the install's secret for this use alone, over the key,
 * the method, the type, the size, when it expires and, for a download, how it
 * is answered. It names one file for one method until it expires, as a
 * bucket's signature does: an upload link at most five minutes, a download
 * link at most one.
 *
 * @module storage/adapters/local-private-store
 * @experimental
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import { keyedDigest } from "../../shared/lib/keyed-digest";
import {
  PRIVATE_DOWNLOAD_URL_MAX_SECONDS,
  PRIVATE_UPLOAD_URL_MAX_SECONDS,
} from "../private-files";
import type {
  ClientUploadData,
  IStorageAdapter,
  PrivateDownloadUrlOptions,
  PrivateUploadUrlOptions,
  StorageAdapterInfo,
  StorageReadOptions,
  StorageStreamOptions,
  StoredObjectHead,
  UploadResult,
} from "../types";

import {
  isWithin,
  LocalStorageAdapter,
  openedFileStream,
} from "./local-adapter";

/** The route a link points at, below the admin API. */
export const LOCAL_FILE_LINK_PATH = "/admin/api/files/local";

/** What this use of the install's secret is called, so its key is its own. */
const LINK_KEY_INFO = "nextly local private file links v1";

/** The methods a link is made for: one to send a file, one to fetch it. */
export type LocalFileLinkMethod = "PUT" | "GET";

/**
 * What a link names, all of it signed: the key, the method, the type, the
 * exact size of an upload (0 for a download), when it stops working, in
 * seconds since the epoch, and for a download the Content-Disposition it is
 * answered with.
 */
export interface LocalFileLinkClaims {
  key: string;
  method: LocalFileLinkMethod;
  mimeType: string;
  size: number;
  expiresAt: number;
  disposition?: string;
}

/** The claims as a link carries them, parsed at the boundary. */
const claimsSchema = z
  .object({
    key: z.string().min(1).max(1024),
    method: z.enum(["PUT", "GET"]),
    mimeType: z.string().max(255),
    size: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    disposition: z.string().max(4096).optional(),
  })
  .strict();

/** The one refusal of a link: expired, altered and misused look alike. */
function linkRefused(reason: string): never {
  throw NextlyError.forbidden({ logContext: { reason } });
}

/** The signature of `payload` under the link key derived from `secret`. */
function signatureOf(payload: string, secret: string): string {
  return keyedDigest(LINK_KEY_INFO, payload, secret);
}

/**
 * A link token for `claims`: the claims, base64url-encoded, a dot, and their
 * signature in hex.
 *
 * @experimental
 */
export function signLocalFileLink(
  claims: LocalFileLinkClaims,
  secret: string
): string {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url"
  );
  return `${payload}.${signatureOf(payload, secret)}`;
}

/**
 * The claims of `token` when it is one this install signed, for `method`,
 * not yet expired at `now` (seconds), and for `size` bytes where the caller
 * presents a size; otherwise a refusal. The signature is compared in
 * constant time, before anything in the token is believed.
 *
 * @experimental
 */
export function verifyLocalFileLink(
  token: string,
  expected: { method: LocalFileLinkMethod; size?: number; now?: number },
  secret: string
): LocalFileLinkClaims {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) linkRefused("local-file-link-malformed");
  const payload = token.slice(0, dot);
  const presented = Buffer.from(token.slice(dot + 1), "utf8");
  const wanted = Buffer.from(signatureOf(payload, secret), "utf8");
  // Lengths first: `timingSafeEqual` throws on unequal ones, and the length
  // of a hex HMAC is no secret.
  if (
    presented.length !== wanted.length ||
    !timingSafeEqual(presented, wanted)
  ) {
    linkRefused("local-file-link-signature");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    linkRefused("local-file-link-malformed");
  }
  const claims = claimsSchema.safeParse(parsed);
  if (!claims.success) linkRefused("local-file-link-malformed");
  if (claims.data.method !== expected.method) {
    linkRefused("local-file-link-wrong-method");
  }
  const now = expected.now ?? Math.floor(Date.now() / 1000);
  if (now > claims.data.expiresAt) linkRefused("local-file-link-expired");
  if (expected.size !== undefined && expected.size !== claims.data.size) {
    linkRefused("local-file-link-wrong-size");
  }
  return claims.data;
}

/** A link's lifetime in seconds: what was asked, within `longest`, at least 1. */
function lifetime(asked: number, longest: number): number {
  if (!Number.isFinite(asked)) return longest;
  return Math.max(1, Math.min(Math.floor(asked), longest));
}

/** A file fetched through a download link, ready to answer with. */
export interface LocalFileDownload {
  stream: ReadableStream<Uint8Array>;
  size: number;
  mimeType: string;
  disposition: string;
}

/** How the private store is set up. */
export interface LocalPrivateStoreConfig {
  /** The folder private files are kept in, outside `public/`. */
  root: string;
  /** The install's secret, read on each link made or checked. */
  secret: () => string;
  /** The route links point at; {@link LOCAL_FILE_LINK_PATH} by default. */
  linkPath?: string;
}

/**
 * The local disk's private store: every call a collection of private files
 * needs, on a folder no public address serves.
 *
 * Reads and atomic writes go through a {@link LocalStorageAdapter} rooted at
 * the folder, so its bounds and its containment check apply here unchanged;
 * this class adds the private calls, a stricter refusal of a key that is not
 * one a private-file store makes, and the link route's two ends.
 *
 * @experimental
 */
export class LocalPrivateStore implements IStorageAdapter {
  private readonly root: string;
  private readonly disk: LocalStorageAdapter;
  private readonly secret: () => string;
  private readonly linkPath: string;

  constructor(config: LocalPrivateStoreConfig) {
    this.root = path.resolve(config.root);
    // No public URL: nothing this adapter writes is ever addressed by one.
    this.disk = new LocalStorageAdapter({ basePath: this.root, baseUrl: "" });
    this.secret = config.secret;
    this.linkPath = (config.linkPath ?? LOCAL_FILE_LINK_PATH).replace(
      /\/+$/,
      ""
    );
  }

  /** The folder private files are kept in. */
  getRoot(): string {
    return this.root;
  }

  getType(): string {
    return "local";
  }

  /**
   * Says it keeps files private: the folder is outside `public/`, so only
   * Nextly's routes reach what the private calls write.
   */
  getInfo(): StorageAdapterInfo {
    return {
      type: "local",
      name: "Local private files",
      supportsSignedUrls: false,
      supportsClientUploads: false,
      supportsPrivateFiles: true,
    };
  }

  /** Refused: a private file is stored through `putPrivate` at core's key. */
  upload(): Promise<UploadResult> {
    return this.refusePublic("upload");
  }

  /** Refused: no private file has a public address. */
  getPublicUrl(): string {
    return this.refusePublic("getPublicUrl");
  }

  private refusePublic(call: string): never {
    throw NextlyError.configuration({
      logMessage: `The local private store forms no public address; ${call}() is not available on it.`,
      logContext: { reason: "local-private-store-public-call", call },
    });
  }

  /**
   * `key` as a path inside the folder, or a refusal. A key is relative,
   * written with `/`, and every segment is a plain name: none empty, none
   * starting with a dot (so no `.` or `..`, and none of the store's own
   * partial files), none holding a backslash or a NUL. Then the resolved path
   * must still be inside the folder.
   */
  private pathOf(key: string): string {
    const segments = key.split("/");
    const plain = segments.every(
      segment =>
        segment !== "" &&
        !segment.startsWith(".") &&
        !segment.includes("\\") &&
        !segment.includes("\0")
    );
    const full = path.resolve(this.root, ...segments);
    if (!plain || full === this.root || !isWithin(this.root, full)) {
      throw NextlyError.internal({
        logContext: { reason: "local-private-key-outside-folder" },
      });
    }
    return full;
  }

  async exists(key: string): Promise<boolean> {
    return this.disk.exists(this.keyChecked(key));
  }

  async delete(key: string): Promise<void> {
    await this.disk.delete(this.keyChecked(key));
  }

  async head(key: string): Promise<StoredObjectHead | null> {
    const stats = await fs.stat(this.pathOf(key)).catch(() => null);
    if (stats === null || !stats.isFile()) return null;
    return { size: stats.size, lastModified: stats.mtime };
  }

  async read(
    key: string,
    options?: StorageReadOptions
  ): Promise<Buffer | null> {
    return this.disk.read(this.keyChecked(key), options);
  }

  async readStream(
    key: string,
    _options?: StorageStreamOptions
  ): Promise<ReadableStream<Uint8Array> | null> {
    const file = await this.disk.openForServing(this.keyChecked(key));
    if (file === null) return null;
    return openedFileStream(file, 0, Math.max(file.size - 1, 0));
  }

  /** Written to a partial file and renamed into place, so a reader sees all of it or none. */
  async putPrivate(
    key: string,
    buffer: Buffer,
    options: { mimeType: string }
  ): Promise<void> {
    await this.disk.uploadAt(this.keyChecked(key), buffer, options);
  }

  /** A refused key rejects the promise rather than throwing, as an async call would. */
  getPrivateUploadUrl(
    key: string,
    mimeType: string,
    options: PrivateUploadUrlOptions
  ): Promise<ClientUploadData> {
    return Promise.resolve().then(() =>
      this.uploadLink(key, mimeType, options)
    );
  }

  /** The upload link for `key`, signed now. */
  private uploadLink(
    key: string,
    mimeType: string,
    options: PrivateUploadUrlOptions
  ): ClientUploadData {
    this.pathOf(key);
    const seconds = lifetime(options.expiresIn, PRIVATE_UPLOAD_URL_MAX_SECONDS);
    const expiresAt = Math.floor(Date.now() / 1000) + seconds;
    const token = signLocalFileLink(
      { key, method: "PUT", mimeType, size: options.contentLength, expiresAt },
      this.secret()
    );
    return {
      uploadUrl: `${this.linkPath}/${token}`,
      path: key,
      method: "PUT",
      headers: { "Content-Type": mimeType },
      expiresAt: new Date(expiresAt * 1000),
    };
  }

  /** A refused key rejects the promise rather than throwing, as an async call would. */
  getPrivateDownloadUrl(
    key: string,
    options: PrivateDownloadUrlOptions
  ): Promise<string> {
    return Promise.resolve().then(() => this.downloadLink(key, options));
  }

  /** The download link for `key`, signed now. */
  private downloadLink(
    key: string,
    options: PrivateDownloadUrlOptions
  ): string {
    this.pathOf(key);
    const seconds = lifetime(
      options.expiresIn,
      PRIVATE_DOWNLOAD_URL_MAX_SECONDS
    );
    const token = signLocalFileLink(
      {
        key,
        method: "GET",
        mimeType: options.contentType ?? "application/octet-stream",
        size: 0,
        expiresAt: Math.floor(Date.now() / 1000) + seconds,
        disposition: options.contentDisposition,
      },
      this.secret()
    );
    return `${this.linkPath}/${token}`;
  }

  /**
   * Take the bytes an upload link's `PUT` sends: the token checked first, a
   * `Content-Length` that is not the signed size refused before anything is
   * read, then the body streamed to a partial file and counted as it
   * arrives. More than the signed size stops the write at once; fewer is
   * refused at the end. Either way the partial file is removed, and only
   * the exact size is renamed into place.
   */
  async receiveUpload(token: string, request: Request): Promise<void> {
    const declared = request.headers.get("content-length");
    const presented =
      declared === null || declared.trim() === ""
        ? undefined
        : Number(declared);
    const claims = verifyLocalFileLink(
      token,
      {
        method: "PUT",
        ...(presented !== undefined ? { size: presented } : {}),
      },
      this.secret()
    );
    await this.writeCounted(claims.key, request.body, claims.size);
  }

  /** Stream `body` to `key`, refusing any size but `size`. */
  async writeCounted(
    key: string,
    body: ReadableStream<Uint8Array> | null,
    size: number
  ): Promise<void> {
    const full = this.pathOf(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const partial = path.join(path.dirname(full), `.${randomUUID()}.partial`);
    const handle = await fs.open(partial, "wx");
    let received = 0;
    try {
      const reader = body?.getReader();
      for (;;) {
        if (reader === undefined) break;
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > size) {
          await reader.cancel().catch(() => undefined);
          throw new NextlyError({
            code: "PAYLOAD_TOO_LARGE",
            publicMessage: "The request is too large.",
            logContext: { reason: "local-upload-over-size" },
          });
        }
        await handle.write(value);
      }
      if (received !== size) {
        throw NextlyError.validation({
          errors: [
            {
              path: "body",
              code: "SIZE_MISMATCH",
              message: "The file is not the size the upload was made for.",
            },
          ],
          logContext: { reason: "local-upload-short" },
        });
      }
      await handle.close();
      await fs.rename(partial, full);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await fs.rm(partial, { force: true });
      throw error;
    }
  }

  /**
   * The file a download link's `GET` names, with how to answer it, or `null`
   * when it is no longer there. The token is checked first.
   */
  async openDownload(token: string): Promise<LocalFileDownload | null> {
    const claims = verifyLocalFileLink(token, { method: "GET" }, this.secret());
    const file = await this.disk.openForServing(this.keyChecked(claims.key));
    if (file === null) return null;
    return {
      stream: openedFileStream(file, 0, Math.max(file.size - 1, 0)),
      size: file.size,
      mimeType: claims.mimeType,
      disposition: claims.disposition ?? "attachment",
    };
  }

  /** `key` itself, once {@link pathOf} has accepted it. */
  private keyChecked(key: string): string {
    this.pathOf(key);
    return key;
  }
}
