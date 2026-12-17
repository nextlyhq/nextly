import { like, or, sql, type AnyColumn, type SQL } from "drizzle-orm";

import { isMissingNamedColumnError } from "../../database/missing-column";
import { redactCredentialsInText } from "../../observability/mask-emails";
import { consoleLogger } from "../../shared/types";
import { isTransientError, withRetry } from "../../storage/retry";

import {
  canonicalStoredPath,
  storedKeysOn,
  type StoredKeys,
} from "./orphan-thumbnails";
import { RETIRED_SIZES_COLUMN } from "./retired-image-sizes-constants";
import type { SizeLocator } from "./size-location";
import {
  copiesToRemove,
  storedFilesOf,
  type MediaFilesRecord,
} from "./stored-files";

/**
 * Removing a media item's stored files, once its record is gone: the one way
 * every delete does it, of one item or of a folder's.
 */

/**
 * The storage surface removal uses: a delete by stored path, per collection,
 * and where the storage serves a path and what kind it is, which locate an
 * image size recorded by its URL alone (`sizeLocatorOf`). The media storage
 * has all three; a storage without the last two removes no such size.
 */
export interface StoredFileRemover {
  delete(filePath: string, collection?: string): Promise<void>;
  /**
   * Whether the collection's storage can keep resized copies beside its
   * files. A remover that cannot say keeps none, and is asked to remove none.
   */
  keepsCopies?(collection?: string): boolean;
  getPublicUrl?(filePath: string, collection?: string): string;
  getStorageType?(collection?: string): string;
}

/**
 * The media collection's place in `storage`, as locating a size asks it, or
 * undefined when the storage cannot say where it serves a file.
 */
function sizeLocatorOf(
  storage: Pick<StoredFileRemover, "getPublicUrl" | "getStorageType">
): SizeLocator | undefined {
  const publicUrl = storage.getPublicUrl?.bind(storage);
  const storageType = storage.getStorageType?.bind(storage);
  if (!publicUrl || !storageType) return undefined;
  return {
    getPublicUrl: filePath => publicUrl(filePath, "media"),
    getType: () => storageType("media"),
  };
}

/**
 * How media records are read against one storage, for the question both
 * sides of a removal ask, "does this record name this file": where an image
 * size recorded by URL alone is on it (`sizeLocatorOf`), and how its stored
 * keys compare (`storedKeysOn`). The files a delete removes and the files
 * another item keeps are read with the same one, so the two answer alike.
 */
export interface StorageReading {
  locator: SizeLocator | undefined;
  keys: StoredKeys;
  /** Whether the storage keeps resized copies beside its files. */
  keepsCopies: boolean;
}

/**
 * The reading of `storage`. One that cannot say its kind compares keys
 * canonically, as a storage whose spellings may be one file.
 */
export function storageReadingOf(
  storage: Pick<
    StoredFileRemover,
    "getPublicUrl" | "getStorageType" | "keepsCopies"
  >
): StorageReading {
  const locator = sizeLocatorOf(storage);
  return {
    locator,
    keys: storedKeysOn(locator?.getType() ?? ""),
    keepsCopies: storage.keepsCopies?.("media") ?? false,
  };
}

/**
 * Every file a removal of `record` takes, as read against one storage: its
 * stored files and, where the storage keeps them, every resized copy it can
 * have. What a removal asks the search for files another item refers to
 * about, so a copy another item names is kept like any other file.
 */
export function filesToRemoveOf(
  record: MediaFilesRecord,
  reading: StorageReading
): string[] {
  return [
    ...storedFilesOf(record, reading.locator).paths,
    ...copiesToRemove(record, reading.keepsCopies, new Set()),
  ];
}

/**
 * A stored path or URL as a log may show it: without the credentials before
 * a host, the query and the fragment, any of which a signed or tokenized URL
 * can carry. What is left still finds the file.
 */
export function storedPathForLog(pathOrUrl: string): string {
  const withoutQuery = pathOrUrl.replace(/[?#].*$/, "");
  // A stored path keeps its spelling; only a URL has credentials to drop.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(withoutQuery)) return withoutQuery;
  try {
    const url = new URL(withoutQuery);
    return `${url.origin}${url.pathname}`;
  } catch {
    return withoutQuery.replace(/\/\/[^/]*@/, "//");
  }
}

/**
 * What a failure said, as a log may show it: an error's message with
 * every URL in it shortened as {@link storedPathForLog} shortens one, any
 * query parameter outside one dropped, and nothing of a thrown value that is
 * not an error, which can hold anything.
 */
export function errorForLog(error: unknown): string {
  if (!(error instanceof Error))
    return "a value that is not an error was thrown";
  // The whole message is judged as every log line is, so a credential's name
  // stays joined to its value (`X-Api-Key: …`, `"token":"…"`) and a `Bearer`
  // credential is found too.
  return redactCredentialsInText(
    error.message
      // Every URL, with a scheme or without one (`//host/...`).
      .replace(/(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s"'<>]+/gi, url =>
        url.startsWith("//")
          ? storedPathForLog(`https:${url}`).slice(6)
          : storedPathForLog(url)
      )
      // A query outside a URL: every parameter after a `?` or `&`.
      .replace(/[?&][^\s=&?#]+=[^\s&#]*/g, "")
  );
}

/**
 * A stored file that could not be removed, by its path, so it can be found.
 * Exported for the media file replace, which removes the old files too.
 */
export function warnNotRemoved(
  filePath: string,
  mediaId: string,
  error: unknown
): void {
  consoleLogger.warn(
    `[MediaService] Could not remove ${storedPathForLog(filePath)} of media ${mediaId}`,
    { error: errorForLog(error) }
  );
}

/**
 * A thumbnail whose stored location the record does not show, by its URL,
 * the one identifier there is: nothing was removed in its place.
 */
export function warnUnlocated(url: string, mediaId: string): void {
  consoleLogger.warn(
    `[MediaService] Left the thumbnail of media ${mediaId} at ${storedPathForLog(url)}: its stored location could not be worked out from the record.`
  );
}

/**
 * An image size whose record names it by URL alone, and which is not shown to
 * be a file of the storage configured now: named, by that URL, the one record
 * of it left once the item is gone, for it to be removed where it is stored.
 * Nothing was removed in its place.
 */
export function warnSizeNotHere(url: string, mediaId: string): void {
  consoleLogger.warn(
    `[MediaService] Left an image size of media ${mediaId} at ${storedPathForLog(url)}: its record names it by URL alone, and that URL is not where the media storage configured now serves a file it holds. Remove it from the storage that serves it.`
  );
}

/** The media columns a search for files another item refers to reads. */
export interface StoredFileColumns {
  filename: AnyColumn;
  /** Read for the resized copies an item can have beside its original. */
  mimeType: AnyColumn;
  url: AnyColumn;
  thumbnailUrl: AnyColumn;
  /** The admin thumbnails' URLs: files of the item's as the 480 px one is. */
  thumbnail96Url: AnyColumn;
  thumbnail320Url: AnyColumn;
}

/** How a search for files another item refers to reads the media table. */
export interface StoredFileSearch {
  columns: StoredFileColumns;
  dialect: "postgresql" | "mysql" | "sqlite";
  /**
   * The retired `sizes` column, while the database still has it; undefined
   * once it is gone. An item stored before image sizes were removed can name
   * a file among its sizes until `nextly media remove-sizes` clears them, so
   * the search reads them for as long as they can be there.
   */
  sizesColumn?: () => Promise<SQL | undefined>;
  /**
   * The rows matching `where`, with the columns `storedFilesOf` reads, the
   * retired `sizes` among them when `sizes` names it.
   */
  read: (where: SQL, sizes: SQL | undefined) => Promise<MediaFilesRecord[]>;
}

/** Names searched per query, so a large folder's chunk stays one bounded statement each. */
const NAMES_PER_QUERY = 50;

/** A stored path's last segment, the part every spelling and URL of it ends in. */
function lastSegment(path: string): string {
  const located = canonicalStoredPath(path).replace(/[?#].*$/, "");
  return located.slice(located.lastIndexOf("/") + 1);
}

/** `char` as a `like` pattern matches it in JSON text: itself, or anything. */
function widenedForJson(char: string): string {
  return char === "\\" || char === '"' || char.charCodeAt(0) < 0x20
    ? "%"
    : char;
}

/**
 * Rows that may refer to a file named `names`: any of whose stored path,
 * URLs or sizes holds one of them, read as text. Wider than the rows that do
 * (`_` is a wildcard here, and a name can occur in another), never narrower,
 * which is what a search for what to keep needs; the caller decides by path.
 */
function mayReferTo(
  search: StoredFileSearch,
  names: readonly string[],
  sizes: SQL | undefined
): SQL {
  const { columns, dialect } = search;
  // The sizes column is JSON on PostgreSQL and MySQL, which `like` cannot
  // read as it is; it is read as its text. Absent once the column is gone.
  const sizesText =
    sizes === undefined
      ? undefined
      : dialect === "postgresql"
        ? sql`${sizes}::text`
        : dialect === "mysql"
          ? sql`cast(${sizes} as char)`
          : sizes;
  const conditions = names.flatMap(name => {
    // A character JSON escapes (a backslash, a double quote, a control
    // character) is written otherwise in the sizes text, and a backslash is
    // `like`'s own escape: each matches anything here, which only widens
    // the rows found.
    const pattern = `%${Array.from(name, widenedForJson).join("")}%`;
    return [
      like(columns.filename, pattern),
      like(columns.url, pattern),
      like(columns.thumbnailUrl, pattern),
      like(columns.thumbnail96Url, pattern),
      like(columns.thumbnail320Url, pattern),
      ...(sizesText === undefined ? [] : [sql`${sizesText} like ${pattern}`]),
    ];
  });
  return or(...conditions) ?? sql`false`;
}

/**
 * Of `paths`, the ones `rows` refer to, each row's files read as a delete of
 * it would remove them and keys compared as `reading`'s storage tells its
 * files apart (`StorageReading`).
 *
 * A row's thumbnail whose stored location its record does not show (an
 * original spelled otherwise than its URL, say) cannot be compared by path;
 * a file whose name it ends in is taken as referred to, since nothing shows
 * it is not. So is one a size recorded by URL alone ends in, where the
 * storage cannot say where it serves a file; where it can, such a size it
 * does not serve is another storage's file, and names none of this one's.
 */
export function pathsReferencedAmong(
  paths: readonly string[],
  rows: readonly MediaFilesRecord[],
  reading: StorageReading
): Set<string> {
  const { keys, locator } = reading;
  const referenced = new Set<string>();
  const unlocatedNames = new Set<string>();
  for (const row of rows) {
    const files = storedFilesOf(row, locator);
    for (const path of files.paths) referenced.add(keys.path(path));
    const unknown = locator === undefined ? files.notHere : [];
    for (const url of [...files.unlocated, ...unknown]) {
      unlocatedNames.add(lastSegment(url));
    }
  }
  return new Set(
    paths.filter(
      path =>
        referenced.has(keys.path(path)) || unlocatedNames.has(lastSegment(path))
    )
  );
}

/**
 * Of `paths`, the stored files another media item still refers to: what a
 * removal of them must keep. Nothing makes a stored path one item's alone,
 * since an import can copy a record and a content-addressed adapter gives
 * one file one key, and an item can refer to a file by its stored path, a
 * URL or one of its sizes, in any of the spellings a storage reads as one.
 *
 * Asked once the change that left the files unreferenced has committed,
 * never inside it: two deletes of copies at once, each reading inside its
 * own transaction on PostgreSQL, would each still see the other's row and
 * both keep the files. Read after its own commit, the later of the two finds
 * the other row gone.
 *
 * `null` when the media table could not be read: then nothing shows any of
 * the files is unreferenced, and none is to be removed. Named in the log,
 * never thrown, since the change it follows has committed.
 */
export async function filesKeptByOthers(
  search: StoredFileSearch,
  paths: readonly string[],
  mediaIds: readonly string[],
  /** The storage the files are removed from, read as the removal reads it. */
  reading: StorageReading
): Promise<Set<string> | null> {
  const names = [...new Set(paths.map(lastSegment).filter(Boolean))];
  const readAll = async (sizes: SQL | undefined) => {
    const rows: MediaFilesRecord[] = [];
    for (let i = 0; i < names.length; i += NAMES_PER_QUERY) {
      rows.push(
        ...(await search.read(
          mayReferTo(search, names.slice(i, i + NAMES_PER_QUERY), sizes),
          sizes
        ))
      );
    }
    return rows;
  };
  try {
    // Asked once per search, so every chunk reads the same columns.
    const sizes = await search.sizesColumn?.();
    let rows: MediaFilesRecord[];
    try {
      rows = await readAll(sizes);
    } catch (error) {
      // The retired column dropped between the ask and the read, as
      // `nextly media remove-sizes --apply --drop` can while a delete runs.
      // It is dropped only once no item names a size file in it, so the
      // search read again without it misses nothing; answering null instead
      // would leave every file of an item whose row is already gone. Told by
      // the driver's code for a missing column, and by its name, so no other
      // failure is read again.
      if (
        sizes === undefined ||
        !isMissingNamedColumnError(error, RETIRED_SIZES_COLUMN)
      ) {
        throw error;
      }
      rows = await readAll(undefined);
    }
    return pathsReferencedAmong(paths, rows, reading);
  } catch (error) {
    consoleLogger.warn(
      mediaIds.length > 0
        ? `[MediaService] Left the files of media ${mediaIds.join(", ")}: could not check whether another item refers to them`
        : `[MediaService] Left ${paths.map(storedPathForLog).join(", ")}: could not check whether a media item refers to them`,
      { error: errorForLog(error) }
    );
    return null;
  }
}

/**
 * Removes every file stored for a deleted item: the original, every image
 * size, the thumbnail made at upload and every resized copy, except any of them in `kept`, the
 * files another item still refers to. Each is removed on its own, retried
 * on a transient failure, so one that fails leaves the others to go, and is
 * named in the log with its item, so the leftover can be found. Never throws:
 * the record is already gone, and a storage failure must not fail its delete.
 *
 * Answers whether every file asked for is gone: `false` when any could not
 * be removed, for a caller holding a record of them to keep it and try
 * again. A file already missing counts as removed, since a storage's delete
 * of one succeeds.
 */
export async function removeStoredFiles(
  storage: StoredFileRemover,
  record: MediaFilesRecord,
  mediaId: string,
  kept: ReadonlySet<string> = new Set()
): Promise<boolean> {
  const { paths, unlocated, notHere } = storedFilesOf(
    record,
    storageReadingOf(storage).locator
  );
  for (const url of unlocated) warnUnlocated(url, mediaId);
  for (const url of notHere) warnSizeNotHere(url, mediaId);
  const copies = copiesToRemove(
    record,
    storageReadingOf(storage).keepsCopies,
    kept
  );
  const removed = await Promise.all(
    [...paths, ...copies]
      .filter(filePath => !kept.has(filePath))
      .map(async filePath => {
        try {
          await withRetry(() => storage.delete(filePath, "media"), {
            maxAttempts: 3,
            baseDelayMs: 500,
            shouldRetry: isTransientError,
            onRetry: (err, attempt) => {
              consoleLogger.warn(
                `[MediaService] Delete retry ${attempt} for ${storedPathForLog(filePath)}`,
                { error: errorForLog(err) }
              );
            },
          });
          return true;
        } catch (error) {
          warnNotRemoved(filePath, mediaId, error);
          return false;
        }
      })
  );
  return removed.every(Boolean);
}
