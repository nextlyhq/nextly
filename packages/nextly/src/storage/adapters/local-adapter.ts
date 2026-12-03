/**
 * Local Disk Storage Adapter
 *
 * Stores files on the local filesystem. Used as the default storage adapter
 * for development when no cloud storage env vars are detected.
 *
 * Files are stored in `./.nextly/uploads/` by default, outside `public/`, so
 * Next.js never serves them as static files: every request for one reaches
 * Nextly's uploads route (`nextly/api/uploads`) at `/uploads/...`, which
 * checks who may read it and sends its headers. A site that kept its files
 * in `./public/uploads/` before reads them from there until they are moved
 * (`previousBasePath`).
 *
 * @example
 * ```typescript
 * const adapter = new LocalStorageAdapter({
 *   basePath: './.nextly/uploads',
 *   baseUrl: '/uploads',
 * });
 *
 * const result = await adapter.upload(buffer, {
 *   filename: 'photo.jpg',
 *   mimeType: 'image/jpeg',
 * });
 * // result.url = '/uploads/2026/04/abc-photo.jpg'
 * // result.path = '2026/04/abc-photo.jpg'
 * // File on disk: ./.nextly/uploads/2026/04/abc-photo.jpg
 * ```
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { NextlyError } from "../../errors/nextly-error";
import { consoleLogger } from "../../shared/types";
import {
  deadlineSignal,
  resolveReadBounds,
  withDeadline,
} from "../fetch-stored-bytes";
import { StorageReadTooLargeError } from "../read-errors";
import type {
  IStorageAdapter,
  UploadOptions,
  UploadResult,
  BulkDeleteResult,
  StorageReadOptions,
  StoredFileEntry,
} from "../types";

import { BaseStorageAdapter } from "./base-adapter";
import {
  UPLOADS_LOCATION_FILE,
  uploadsWriteFolder,
} from "./local-uploads-location";

// ============================================================
// Configuration
// ============================================================

export interface LocalAdapterConfig {
  /** Directory to store files (default: ./.nextly/uploads) */
  basePath: string;
  /** URL prefix for serving files (default: /uploads) */
  baseUrl: string;
  /**
   * The folder this storage kept its files in before `basePath`
   * (`./public/uploads` for the default local storage). A file not found in
   * `basePath` is read, served and deleted from here, so every stored
   * address keeps answering before, during and after the files are moved
   * (`nextly media move-uploads`). New uploads go on being written here
   * while it holds files and no move has started, so upgrading changes
   * nothing on disk by itself (`local-uploads-location`).
   *
   * @experimental
   */
  previousBasePath?: string;
}

/**
 * A stored file opened for sending to a client, as {@link LocalStorageAdapter.openForServing}
 * returns it. The caller owns `handle` and closes it, directly or by reading
 * it through a stream that closes it at the end.
 */
export interface OpenedStoredFile {
  /** The open descriptor every byte of the response is read from. */
  handle: fs.FileHandle;
  /** Its size, from the same descriptor. */
  size: number;
  /** When it was last written, from the same descriptor. */
  modified: Date;
}

/**
 * Failures that mean "there is no servable file at this path" rather than
 * "the disk could not be read": a missing name, a name through something that
 * is not a folder, a name too long or looping through links, and a name the
 * platform refuses outright (a NUL byte).
 */
const ABSENT_FILE_CODES = new Set([
  "ENOENT",
  "ENOTDIR",
  "ENAMETOOLONG",
  "ELOOP",
  "ERR_INVALID_ARG_VALUE",
  "ERR_INVALID_ARG_TYPE",
]);

function isAbsentFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && ABSENT_FILE_CODES.has(code);
}

/**
 * Opening never waits on the file: a FIFO placed in the folder would
 * otherwise hold a threadpool slot until something wrote to it. It changes
 * nothing for a regular file, and the platforms without the flag get 0.
 */
const OPEN_FOR_SERVING = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);

/**
 * The marker a route serving local uploads sets when it loads, on the global
 * object so a second copy of this module in another server bundle sees it.
 */
const UPLOADS_ROUTE_LOADED = Symbol.for("nextly.local-uploads-route-loaded");

/** Whether the unserved-upload warning has been given in this process. */
let unservedWarningGiven = false;

/** Where serving local uploads, and the route it needs, are explained. */
const LOCAL_UPLOADS_DOCS_URL =
  "https://nextlyhq.com/docs/guides/media-storage#how-local-uploads-are-served";

/**
 * Record that a route serving local uploads has loaded in this process, so
 * an upload made in production is not warned about.
 */
export function markLocalUploadsRouteLoaded(): void {
  Reflect.set(globalThis, UPLOADS_ROUTE_LOADED, true);
}

function localUploadsRouteLoaded(): boolean {
  return Reflect.get(globalThis, UPLOADS_ROUTE_LOADED) === true;
}

/**
 * Warn, once per process, when a production server stores a file locally and
 * no route serving local uploads has loaded.
 *
 * Uploads are kept outside `public/`, so without the route no file has an
 * address that answers; a site still writing to `public/uploads` (not yet
 * moved) has a file uploaded after `next start` answer 404 until the server
 * restarts, since Next.js reads `public/` once. Asked at upload time rather
 * than at boot:
 * Next.js loads route modules after the instrumentation hook has run, so at
 * boot the route has not loaded yet even where it exists, and by the first
 * upload it has, unless the app turned `preloadEntriesOnStart` off.
 *
 * @param publicUrl - The URL the stored file was given
 * @param baseUrl - This adapter's URL prefix, for the route's location
 */
function warnIfUploadUnserved(publicUrl: string, baseUrl: string): void {
  if (process.env.NODE_ENV !== "production") return;
  if (unservedWarningGiven || localUploadsRouteLoaded()) return;
  unservedWarningGiven = true;
  consoleLogger.warn(
    `[Nextly] ${publicUrl} was stored on local disk, but no route serving ${baseUrl}/ has loaded in this server, ` +
      "so its address answers 404 (a file still kept in public/ answers only once the server restarts). " +
      `Add app${baseUrl}/[...path]/route.ts exporting GET and HEAD from createUploadsHandlers (nextly/api/uploads): ` +
      LOCAL_UPLOADS_DOCS_URL
  );
}

// Track whether we've already added to .gitignore this session
let gitignoreUpdated = false;

// ============================================================
// Reading
// ============================================================

/** How much of a file one `read` syscall pulls into memory. */
const READ_CHUNK_BYTES = 64 * 1024;

/**
 * Buffer an open file, refusing it once more than `maxBytes` has arrived.
 *
 * Counted as it ARRIVES rather than taken from the size the descriptor
 * reported, because the two disagree exactly where the cap matters: a file
 * still being appended to answers honestly about its size and grows anyway,
 * and a path whose metadata cannot describe its contents at all — a FIFO
 * reports zero bytes and delivers as many as its writer sends — passes any
 * cap on the strength of that zero.
 *
 * @param handle - An open descriptor, whose position this advances
 * @param filePath - The caller's path, carried only in the refusal
 * @param maxBytes - The cap this read runs under
 */
async function readCounted(
  handle: fs.FileHandle,
  filePath: string,
  maxBytes: number,
  signal: AbortSignal
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  let received = 0;

  for (;;) {
    /*
     * Checked before each syscall, so a read the caller has already given up on
     * stops asking for more. It cannot cancel the one in flight — no filesystem
     * call takes a signal — but it bounds the abandoned work to a SINGLE chunk
     * rather than the whole file, which is the difference between one blocked
     * threadpool slot and one held for as long as the file is long.
     */
    if (signal.aborted) throw signal.reason as Error;

    const { bytesRead } = await handle.read(chunk, 0, READ_CHUNK_BYTES, null);
    if (bytesRead === 0) break;

    received += bytesRead;
    if (received > maxBytes) {
      throw new StorageReadTooLargeError(filePath, maxBytes, received);
    }
    // Copied, because the next iteration reads back into the same buffer.
    chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
  }

  return Buffer.concat(chunks);
}

/**
 * Whether `candidate` names `base` itself or something below it.
 *
 * Asked of the relative path between the two rather than of a string prefix,
 * because a prefix also matches a SIBLING whose name starts with the base's:
 * `public/uploads-private` begins with `public/uploads`. Every check that a
 * path stays inside the storage folder goes through this one test.
 *
 * Exported so the private store kept beside the uploads folder asks the same
 * question of its own folder, rather than a second spelling of it.
 *
 * @param base - An absolute, resolved folder
 * @param candidate - An absolute, resolved path
 */
export function isWithin(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate);
  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * The bytes of an opened file from `start` to `end` inclusive, read from its
 * open descriptor as the client takes them, and the descriptor closed when
 * the last one is sent or the client goes away. Memory holds one chunk at a
 * time, whatever the file's size. Kept here, beside {@link OpenedStoredFile},
 * so the uploads route and the private store hand files over one way.
 */
export function openedFileStream(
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

/**
 * Open `realPath` for serving and describe it from that descriptor, or null
 * when it is missing or not a regular file. A disk that cannot be read
 * throws, so a caller does not answer "no such file" during an outage.
 */
async function openRegularFile(
  realPath: string
): Promise<OpenedStoredFile | null> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(realPath, OPEN_FOR_SERVING);
  } catch (error) {
    if (isAbsentFileError(error)) return null;
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      await handle.close();
      return null;
    }
    return { handle, size: stats.size, modified: stats.mtime };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

/**
 * The first answer `look` finds across `folders`, in their order. With two
 * folders, the first is asked once more when neither had the file: a move
 * running meanwhile puts a file in the current folder and only then removes
 * it from the previous one, so a lookup that asked the current folder just
 * before the file arrived, and the previous one just after it left, missed a
 * file that was there throughout. The second ask finds it.
 *
 * @param folders - The folders to ask, the current one first
 * @param look - Asks one folder; null when the file is not there
 */
export async function firstFoundIn<T>(
  folders: readonly string[],
  look: (folder: string) => Promise<T | null>
): Promise<T | null> {
  for (const folder of folders) {
    const found = await look(folder);
    if (found !== null) return found;
  }
  return folders.length > 1 ? look(folders[0]) : null;
}

// ============================================================
// Adapter Implementation
// ============================================================

export class LocalStorageAdapter extends BaseStorageAdapter {
  private readonly basePath: string;
  private readonly baseUrl: string;
  /** The folder files were kept in before `basePath`, if any. */
  private readonly previousBasePath: string | undefined;
  /**
   * Each folder's real path, links resolved, once one has been read: it is
   * asked on every file served, and a stale entry can only refuse a file
   * (its real path no longer sits under it), never admit one.
   */
  private readonly realFolders = new Map<string, string>();

  constructor(config: LocalAdapterConfig) {
    super();
    // Resolve basePath to absolute to prevent traversal issues
    this.basePath = path.resolve(config.basePath);
    // Ensure baseUrl has no trailing slash
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    const previous =
      config.previousBasePath === undefined
        ? undefined
        : path.resolve(config.previousBasePath);
    // The same folder twice is one folder: nothing to fall back to.
    this.previousBasePath = previous === this.basePath ? undefined : previous;
  }

  /**
   * The folders this storage keeps files in: `current` is where it keeps
   * them now, and `previous` where it kept them before, when it has one.
   *
   * @experimental
   */
  getFolders(): { current: string; previous?: string } {
    return this.previousBasePath === undefined
      ? { current: this.basePath }
      : { current: this.basePath, previous: this.previousBasePath };
  }

  /**
   * Every folder a stored file is looked for in, the current one first. A
   * file in both (which a move never makes: it never overwrites a file that
   * differs) is the current folder's.
   */
  private readFolders(): string[] {
    return this.previousBasePath === undefined
      ? [this.basePath]
      : [this.basePath, this.previousBasePath];
  }

  /** The folder a new file is written to (see `local-uploads-location`). */
  private async writeFolder(): Promise<string> {
    if (this.previousBasePath === undefined) return this.basePath;
    return (await uploadsWriteFolder(this.basePath, this.previousBasePath)) ===
      "previous"
      ? this.previousBasePath
      : this.basePath;
  }

  /**
   * Upload file to local disk.
   * Creates directories as needed and writes the file buffer.
   */
  async upload(buffer: Buffer, options: UploadOptions): Promise<UploadResult> {
    // Generate a unique key using the base class helper
    const key = this.generateKey(options.filename, options.folder);

    // Resolve full path and verify it's within the folder written to
    const fullPath = this.resolveAndValidate(key, await this.writeFolder());

    // Create parent directories
    await fs.mkdir(path.dirname(fullPath), { recursive: true });

    // Write the file
    await fs.writeFile(fullPath, buffer);

    // Auto-add uploads dir to .gitignore on first upload
    await this.ensureGitignore();

    const url = this.getPublicUrl(key);
    warnIfUploadUnserved(url, this.baseUrl);

    return { url, path: key };
  }

  /**
   * Write a file at exactly `filePath`, beside a file already stored.
   *
   * Written to a temporary name and then renamed into place, so a request
   * reading the file while another writes it sees the whole file or none,
   * never part of one. The path is checked to stay inside the storage's
   * folder, as every other path here is.
   *
   * @experimental
   */
  async uploadAt(
    filePath: string,
    buffer: Buffer,
    _options: { mimeType: string }
  ): Promise<UploadResult> {
    const folder = await this.writeFolder();
    const fullPath = this.resolveAndValidate(filePath, folder);
    // Core passes only keys it derived from a stored file, which need no
    // tidying. One that does (a `..`, a leading slash) would be stored under
    // another key than the one it was given, so it is refused rather than
    // reported as somewhere it is not.
    const stored = path.relative(folder, fullPath).split(path.sep).join("/");
    if (stored !== filePath) {
      throw NextlyError.internal({
        logContext: { reason: "upload-at-key-not-canonical" },
      });
    }
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    // A short name of its own beside the file, rather than the file's name
    // with more added: a name near the 255-byte limit fits as the file, but
    // not with a suffix on it.
    const partial = path.join(
      path.dirname(fullPath),
      `.${randomUUID()}.partial`
    );
    try {
      await fs.writeFile(partial, buffer);
      await fs.rename(partial, fullPath);
    } catch (error) {
      await fs.rm(partial, { force: true });
      throw error;
    }
    return { url: this.getPublicUrl(filePath), path: filePath };
  }

  /**
   * Delete file from local disk.
   * Silently succeeds if the file doesn't exist.
   */
  async delete(filePath: string): Promise<void> {
    // From every folder the file could be in, so a file not yet moved is
    // deleted as surely as one that was. The folder new files go to is
    // last: a move running beside this copies from the other folder into
    // that one, and checks after each copy that the original is still there,
    // so a delete that removes the original first is always seen, and the
    // copy taken back, rather than leaving the deleted file served.
    const writeFolder = await this.writeFolder();
    const folders = [
      ...this.readFolders().filter(folder => folder !== writeFolder),
      writeFolder,
    ];
    for (const folder of folders) {
      // Validate the path is within the folder before deleting
      let fullPath: string;
      try {
        fullPath = this.resolveAndValidate(filePath, folder);
      } catch {
        // Path traversal attempt or invalid path - silently ignore
        return;
      }

      try {
        await fs.unlink(fullPath);
      } catch (err) {
        // ENOENT = file not found - that's fine, it's already gone
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw err;
        }
      }
    }
  }

  /**
   * Bulk delete files from local disk.
   * Uses parallel unlinks with Promise.allSettled for best performance.
   */
  async bulkDelete(filePaths: string[]): Promise<BulkDeleteResult> {
    const results = await Promise.allSettled(
      filePaths.map(async filePath => {
        await this.delete(filePath);
        return filePath;
      })
    );

    const successful: string[] = [];
    const failed: Array<{ filePath: string; error: string }> = [];

    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        successful.push(filePaths[index]);
      } else {
        failed.push({
          filePath: filePaths[index],
          error: result.reason?.message || "Unknown error",
        });
      }
    });

    return { successful, failed };
  }

  /**
   * Check if file exists on local disk.
   */
  async exists(filePath: string): Promise<boolean> {
    const found = await firstFoundIn(this.readFolders(), async folder => {
      try {
        await fs.access(this.resolveAndValidate(filePath, folder));
        return true;
      } catch {
        // Not in this folder: the next is asked.
        return null;
      }
    });
    return found === true;
  }

  /**
   * Every file under the uploads folders, by its stored path (relative, with
   * `/`), and when it was last written: the current folder's, then the
   * previous folder's not already listed. The `.gitignore` the adapter writes
   * there and the current folder's location record are its own, not stored
   * files.
   */
  async *list(): AsyncIterable<StoredFileEntry> {
    const listed = new Set<string>();
    for (const folder of this.readFolders()) {
      for await (const entry of this.listFolder(folder)) {
        if (listed.has(entry.path)) continue;
        listed.add(entry.path);
        yield entry;
      }
    }
  }

  /** The stored files below one folder, as {@link list} describes them. */
  private async *listFolder(folder: string): AsyncIterable<StoredFileEntry> {
    const entries = await fs
      .readdir(folder, { recursive: true, withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        // No uploads folder yet: nothing is stored.
        if (error.code === "ENOENT") return [];
        throw error;
      });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      const relative = path.relative(folder, full).split(path.sep).join("/");
      if (relative === ".gitignore" || relative === UPLOADS_LOCATION_FILE) {
        continue;
      }
      // A file removed since the folder was read (a delete running at the
      // same time) is no longer stored: skipped, and the listing goes on.
      // Any other failure to read it still ends the listing.
      const stats = await fs
        .stat(full)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
      if (!stats) continue;
      yield { path: relative, lastModified: stats.mtime };
    }
  }

  /**
   * Get public URL for a file.
   * Returns baseUrl + relative path, the address the uploads route serves.
   */
  getPublicUrl(filePath: string): string {
    const cleanPath = filePath.replace(/^\/+/, "");
    return `${this.baseUrl}/${cleanPath}`;
  }

  /**
   * The URL prefix this adapter's files are served under, without a trailing
   * slash, as {@link getPublicUrl} builds URLs from it.
   */
  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * The stored path a request path names, or null when it is not under this
   * adapter's `baseUrl`. The inverse of {@link getPublicUrl}: the request
   * path arrives percent-encoded, so each segment is decoded, and one that
   * does not decode names nothing. An absolute `baseUrl` (another host)
   * answers on no path of this server.
   *
   * @param urlPath - A request's path, such as `/uploads/2026/04/x.png`
   */
  storedPathForUrl(urlPath: string): string | null {
    if (!this.baseUrl.startsWith("/") && this.baseUrl !== "") return null;
    const prefix = `${this.baseUrl}/`;
    if (!urlPath.startsWith(prefix)) return null;
    const rest = urlPath.slice(prefix.length);
    if (rest === "") return null;
    try {
      return rest.split("/").map(decodeURIComponent).join("/");
    } catch {
      return null;
    }
  }

  /**
   * The key a stored path names once tidied as every operation here tidies
   * it (leading slashes dropped, `../` removed, the path resolved inside the
   * folder), relative and with `/`; or null when it names nothing inside
   * the folder. Anything that decides about a file by its key decides on
   * this one, so it judges the very file that is opened.
   *
   * @param filePath - A stored path, as an address decodes to it
   * @experimental
   */
  canonicalKey(filePath: string): string | null {
    try {
      const key = path
        .relative(this.basePath, this.resolveAndValidate(filePath))
        .split(path.sep)
        .join("/");
      return key === "" ? null : key;
    } catch {
      return null;
    }
  }

  /**
   * Open a stored file to send to a client, or null when there is no file
   * this adapter would serve at that path.
   *
   * The same containment check as every other operation decides the path,
   * and then the REAL path, links resolved, must still sit inside the real
   * storage folder, so a link placed in the folder cannot hand out a file
   * from elsewhere on the disk. Names with a segment starting with `.` are
   * never served: no generated key has one, and the folder may hold files
   * of its own such as a `.gitignore`.
   *
   * Opened once and described from that descriptor, so the size and date a
   * response states belong to the bytes it sends. Nothing is read here: the
   * caller streams from the handle, which is what lets a file larger than
   * {@link read}'s cap be served without holding it in memory.
   *
   * A missing file is null; a disk that cannot be read throws, so a caller
   * does not answer "no such file" during an outage.
   *
   * @param filePath - A stored path, relative to the storage folder
   */
  async openForServing(filePath: string): Promise<OpenedStoredFile | null> {
    return firstFoundIn(this.readFolders(), folder =>
      this.openInFolder(filePath, folder)
    );
  }

  /** {@link openForServing}, asked of one folder. */
  private async openInFolder(
    filePath: string,
    folder: string
  ): Promise<OpenedStoredFile | null> {
    const realPath = await this.servablePathIn(filePath, folder);
    return realPath === null ? null : openRegularFile(realPath);
  }

  /**
   * The real path {@link openForServing} may open for `filePath` in
   * `folder`, or null: a path leaving the folder, a name with a segment
   * starting with `.`, a missing file, or a link resolving outside it.
   */
  private async servablePathIn(
    filePath: string,
    folder: string
  ): Promise<string | null> {
    let fullPath: string;
    try {
      fullPath = this.resolveAndValidate(filePath, folder);
    } catch {
      return null;
    }
    const relative = path.relative(folder, fullPath);
    if (
      relative === "" ||
      relative.split(path.sep).some(part => part.startsWith("."))
    ) {
      return null;
    }
    try {
      const [realBase, realFile] = await Promise.all([
        this.realFolder(folder),
        fs.realpath(fullPath),
      ]);
      return isWithin(realBase, realFile) ? realFile : null;
    } catch (error) {
      if (isAbsentFileError(error)) return null;
      throw error;
    }
  }

  /** `folder`'s real path, read once and kept (see `realFolders`). */
  private async realFolder(folder: string): Promise<string> {
    const kept = this.realFolders.get(folder);
    if (kept !== undefined) return kept;
    const real = await fs.realpath(folder);
    this.realFolders.set(folder, real);
    return real;
  }

  /**
   * Get storage type identifier.
   */
  getType(): string {
    return "local";
  }

  /**
   * Read file contents from local disk.
   *
   * Returns the file buffer, or `null` if the file is not found.
   *
   * Honours the caller's bounds, which matters MORE here than anywhere else:
   * this is the default backend, so a bound the cloud adapters keep and this
   * one ignores is a bound that does nothing in the commonest deployment.
   *
   * Both bounds are enforced against ONE open descriptor. Resolving the name,
   * asking for its size and then reading it again by name resolves the same
   * name three times: a file replaced in between is read under a cap measured
   * on the file it displaced, and one appended to in between is buffered whole
   * however small it was when asked. The descriptor settles the first, and
   * counting the bytes as they arrive settles the second.
   */
  async read(
    filePath: string,
    options?: StorageReadOptions
  ): Promise<Buffer | null> {
    return firstFoundIn(this.readFolders(), folder =>
      this.readInFolder(filePath, folder, options)
    );
  }

  /** {@link read}, asked of one folder. */
  private async readInFolder(
    filePath: string,
    folder: string,
    options?: StorageReadOptions
  ): Promise<Buffer | null> {
    let fullPath: string;
    try {
      fullPath = this.resolveAndValidate(filePath, folder);
    } catch {
      // A path escaping the storage directory, which is a refusal rather than
      // an absence — but this method's contract has no way to say so, and its
      // callers have always read a traversal attempt as "no such file".
      return null;
    }

    /*
     * The DEFAULTS apply here too, which is the whole reason this goes through
     * the shared resolver. A caller naming no cap still gets one — the media
     * pipeline reads without options — and before this the URL-backed adapters
     * inherited a bound from `safeFetch` while this one, the default backend,
     * had none at all.
     */
    const bounds = resolveReadBounds(options);

    /*
     * RACED rather than cancelled, which is the only bound available to it: a
     * filesystem call runs on the libuv threadpool and takes no signal, so a
     * `basePath` on an unresponsive network mount blocks `open` and `read`
     * with nothing to interrupt them. The work below keeps running and closes
     * its own descriptor whichever side wins; what the race buys is that
     * `read` answers within the deadline it advertised instead of holding its
     * caller for as long as the mount stays down.
     */
    const deadline = deadlineSignal(bounds.timeoutMs, filePath);
    const work = this.readWithinCap(
      fullPath,
      filePath,
      bounds.maxBytes,
      deadline.signal
    );
    /*
     * A lost race rejects the caller from `withDeadline` and leaves this
     * promise to settle with nobody attached — an unhandled rejection for a
     * read whose outcome has already been reported.
     */
    void work.catch(() => undefined);
    try {
      return await withDeadline(work, deadline.signal);
    } finally {
      /*
       * Whichever side won. If the deadline fired, clearing is a no-op; if the
       * read finished first, this is what stops a timer per read sitting on the
       * heap for the whole timeout with nobody left to answer.
       */
      deadline.cancel();
    }
  }

  // ============================================================
  // Private Helpers
  // ============================================================

  /**
   * Read one opened file, refusing it the moment it exceeds the cap.
   *
   * Split out so the whole descriptor lifetime — open, size, read, close —
   * sits inside a single promise the caller can race, and so the close in its
   * `finally` still runs when that race has already answered the caller.
   *
   * @param fullPath - Absolute path, already validated against `basePath`
   * @param filePath - The caller's path, carried only in the refusal
   * @param maxBytes - The cap this read runs under
   */
  private async readWithinCap(
    fullPath: string,
    filePath: string,
    maxBytes: number,
    signal: AbortSignal
  ): Promise<Buffer | null> {
    const handle = await fs.open(fullPath, "r").catch(() => null);
    // A missing file, and every other reason opening one fails — the same
    // answer this method gave when it resolved the name a second time.
    if (handle === null) return null;

    try {
      /*
       * A cheap refusal from the descriptor's OWN metadata, so an oversized
       * file costs one fstat rather than a walk up to the cap. It cannot stand
       * alone, which is why the counting below is not redundant with it.
       */
      /*
       * Checked before the fstat, not only inside the chunk loop below. An
       * `open` that completes AFTER the deadline has already answered the
       * caller would otherwise spend a second filesystem call — on the same
       * stalled mount, blocking another threadpool slot — for a result nobody
       * is waiting for. The `finally` still closes the descriptor.
       */
      if (signal.aborted) throw signal.reason as Error;

      const { size } = await handle.stat();
      if (size > maxBytes) {
        /*
         * Thrown rather than returned as `null`, because refusing a file that
         * IS there is not the same answer as not finding one — and a caller
         * told `null` would go on to treat a present file as missing.
         */
        throw new StorageReadTooLargeError(filePath, maxBytes, size);
      }
      return await readCounted(handle, filePath, maxBytes, signal);
    } catch (error) {
      // The refusal is an answer about a file that exists, so it travels;
      // everything else keeps reading as absence, unchanged.
      if (error instanceof StorageReadTooLargeError) throw error;
      return null;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  /**
   * Resolve a relative file path to an absolute path within `folder` (the
   * current folder unless one of the others is named).
   * Throws if the resolved path would escape it (path traversal attack).
   */
  private resolveAndValidate(
    filePath: string,
    folder: string = this.basePath
  ): string {
    // Sanitize: remove any leading slashes or traversal sequences
    const sanitized = filePath.replace(/^[/\\]+/, "").replace(/\.\.[/\\]/g, "");
    const fullPath = path.resolve(folder, sanitized);

    // Verify the resolved path is still within the folder
    if (!isWithin(folder, fullPath)) {
      throw new Error(
        `Path traversal detected: ${filePath} resolves outside of storage directory`
      );
    }

    return fullPath;
  }

  /**
   * Auto-add the uploads directory to .gitignore on first upload.
   * Prevents accidentally committing uploaded files to git.
   */
  private async ensureGitignore(): Promise<void> {
    if (gitignoreUpdated) return;
    gitignoreUpdated = true;

    try {
      // Find .gitignore relative to basePath (go up to find project root)
      // basePath is typically ./.nextly/uploads, so project root is ../../
      const projectRoot = path.resolve(this.basePath, "..", "..");
      const gitignorePath = path.join(projectRoot, ".gitignore");

      let content = "";
      try {
        content = await fs.readFile(gitignorePath, "utf-8");
      } catch {
        // .gitignore doesn't exist, we'll create it
      }

      // Check if uploads dir is already ignored, itself or by a folder
      // above it (a new project ignores all of `.nextly/`)
      const uploadsDirRelative = path
        .relative(projectRoot, this.basePath)
        .split(path.sep)
        .join("/");
      const ignorePattern = uploadsDirRelative + "/";
      const parts = uploadsDirRelative.split("/");
      const ignoredAlready = parts.some((_, index) => {
        const folder = `${parts.slice(0, index + 1).join("/")}/`;
        return content
          .split(/\r?\n/)
          .some(line => line.trim() === folder || line.trim() === `/${folder}`);
      });

      if (!ignoredAlready) {
        const newEntry = `\n# Nextly local uploads (auto-added)\n${ignorePattern}\n`;
        await fs.writeFile(gitignorePath, content + newEntry, "utf-8");
      }
    } catch {
      // Non-critical: if we can't update .gitignore, uploads still work
    }
  }
}

/**
 * The adapter as a {@link LocalStorageAdapter}, or null when it is not one.
 *
 * Judged by the adapter's type and the methods serving needs rather than by
 * `instanceof`, because a route bundle and the storage it reads can each
 * hold a copy of this module, and `instanceof` is false across two copies of
 * one class.
 *
 * @param adapter - Any storage adapter, or nothing
 */
export function asLocalStorageAdapter(
  adapter: IStorageAdapter | null | undefined
): LocalStorageAdapter | null {
  if (!adapter || adapter.getType() !== "local") return null;
  if (adapter instanceof LocalStorageAdapter) return adapter;
  const candidate = adapter as Partial<LocalStorageAdapter>;
  return typeof candidate.storedPathForUrl === "function" &&
    typeof candidate.openForServing === "function"
    ? (adapter as LocalStorageAdapter)
    : null;
}

/**
 * Reset the once-per-process state: gitignore tracking, the unserved-upload
 * warning and the route marker (for testing)
 */
export function resetLocalAdapterState(): void {
  gitignoreUpdated = false;
  unservedWarningGiven = false;
  Reflect.deleteProperty(globalThis, UPLOADS_ROUTE_LOADED);
}
