/**
 * Media as the archive writes it: the folders, a record per media item, and
 * each file once, by the SHA-256 of its bytes.
 *
 * A record's stored fingerprint (`media.sha256`) says which records share a
 * file, but it is never trusted for the file the archive holds: an earlier
 * release that replaced a file may have left the previous file's fingerprint
 * on the record. So with files included, every record's file is read, and
 * the SHA-256 of the bytes read is the record's `sha256` in the archive and
 * the file's name. Two records whose files hash the same are one file in the
 * archive. A record that had no fingerprint yet gets the one just read
 * (`keepMediaHash`), as the background fill would give it.
 *
 * With files left out nothing is read but what a record lacks: its own
 * fingerprint stands, and one it lacks is worked out now
 * (`mediaHashWhenMissing`), so every record still names its file.
 *
 * A record whose file storage does not hold is still written, with no
 * `sha256`, and named in the result.
 *
 * @module domains/data/archive/site/media-part
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import type { Table } from "drizzle-orm";

import { NextlyError } from "../../../../errors/nextly-error";
import { tagsFromStored } from "../../../../schemas/_internal/sqlite-tag-list";
import {
  isContentHash,
  wholeReadOptions,
  type StoredFileReading,
} from "../../../media/hash-backfill/content-hash";
import {
  keepMediaHash,
  mediaHashWhenMissing,
  type MediaHashSubject,
} from "../../../media/hash-backfill/hash-when-missing";
import type { OutgoingFilter } from "../../secrets/outgoing-filter";
import { MEDIA_FOLDERS_PATH, MEDIA_INDEX_PATH } from "../format";
import type { PartWriter } from "../part-writer";
import type { ArchiveMediaFile } from "../write-archive";

import {
  coreTable,
  instantOf,
  keptRows,
  propertiesByColumn,
  type ArchiveDb,
  type Row,
} from "./core-rows";

/** How many media rows one read asks for. */
const PAGE = 200;

/** A file's SHA-256 and length, as storage holds it now. */
interface Measured {
  readonly sha256: string;
  readonly size: number;
}

/** A web stream's chunks as a Node stream. */
function readableOf(stream: ReadableStream<Uint8Array>): Readable {
  const reader = stream.getReader();
  return Readable.from(
    (async function* () {
      let done = false;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) {
            done = true;
            return;
          }
          yield Buffer.from(next.value);
        }
      } finally {
        // Stopped before its end, the file is cancelled, so storage stops
        // sending it; read to its end, it is only let go.
        if (done) reader.releaseLock();
        else await reader.cancel().catch(() => undefined);
      }
    })()
  );
}

/**
 * The file at `path` as storage holds it, streamed where storage can; `null`
 * when it holds none. Read whole, it is capped at the size its record names
 * (`wholeReadOptions`), as a fingerprint's read is: the default cap is meant
 * for a fetched response, and would refuse a file the site accepted.
 */
async function openStored(
  storage: StoredFileReading,
  path: string,
  size: number | null
): Promise<Readable | null> {
  if (storage.readStream) {
    const stream = await storage.readStream(path);
    return stream ? readableOf(stream) : null;
  }
  if (storage.read) {
    const options = wholeReadOptions(size ?? undefined, undefined);
    const bytes = await (options === undefined
      ? storage.read(path)
      : storage.read(path, options));
    return bytes ? Readable.from([bytes]) : null;
  }
  throw NextlyError.configuration({
    logMessage:
      "The media storage cannot read a stored file back, so an archive cannot hold the site's media files.",
    logContext: { reason: "storage-cannot-read" },
  });
}

/**
 * The SHA-256 and length of the file at `path`, read once, streamed where
 * storage can stream. The digest is spelled as the media fingerprint is
 * (`contentHashOf`: SHA-256 as lowercase hex), so a record and the archive
 * never name one file two ways.
 */
async function measure(
  storage: StoredFileReading,
  path: string,
  recordedSize: number | null
): Promise<Measured | null> {
  const source = await openStored(storage, path, recordedSize);
  if (source === null) return null;
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of source) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(bytes);
    size += bytes.length;
  }
  return { sha256: hash.digest("hex"), size };
}

/** A row by column name, renamed to the table's property names as a line carries them. */
function lineOf(table: Table, row: Row, instants: readonly string[]): Row {
  const properties = propertiesByColumn(table);
  const out: Row = {};
  for (const [column, value] of Object.entries(row)) {
    const property = properties.get(column) ?? column;
    out[property] = instants.includes(property) ? instantOf(value) : value;
  }
  return out;
}

/**
 * A record's tags as a list. Every dialect's column answers one now:
 * PostgreSQL's text array, MySQL's JSON, and SQLite's tag-list column, which
 * reads its JSON text back as a list. Text reaches here only from a read
 * that skips the column's own mapping, and is read exactly as that column
 * reads what it stores (`tagsFromStored`), so the archive and the column
 * never read one stored value two ways (`[1,2]` is one tag to both).
 */
function tagsOf(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(String);
  return typeof value === "string" ? tagsFromStored(value) : null;
}

/** What the media parts hold beyond their lines. */
export interface MediaWritten {
  /** Each file once, to be read again when the archive is put together. */
  readonly files: ArchiveMediaFile[];
  /** The records whose file storage did not hold, by id. */
  readonly missing: string[];
}

/** What the media parts are written from. */
interface MediaArgs {
  readonly db: ArchiveDb;
  readonly dialect: string;
  readonly filter: OutgoingFilter;
  readonly storage: StoredFileReading;
  readonly writer: PartWriter;
  readonly includeFiles: boolean;
}

/** Write `media/folders.ndjson`. */
async function writeFolders(args: MediaArgs): Promise<void> {
  const folders = coreTable(args.dialect, "media_folders");
  const lines = args.writer.lines({
    description: { kind: "media-folders" },
    pathOf: () => MEDIA_FOLDERS_PATH,
    whole: true,
  });
  for await (const { kept } of keptRows({
    ...args,
    table: "media_folders",
    pageSize: PAGE,
  })) {
    await lines.add(lineOf(folders, kept, ["createdAt", "updatedAt"]));
  }
  await lines.end();
}

/**
 * The SHA-256 a record's line names: of its file as read now, with files
 * included; its own, or one worked out now where it has none, without.
 */
function sha256Of(
  args: MediaArgs,
  subject: MediaHashSubject,
  files: Map<string, ArchiveMediaFile>
): Promise<string | null> {
  return args.includeFiles
    ? fileOf(args, subject, files)
    : mediaHashWhenMissing({ db: args.db, storage: args.storage }, subject);
}

/** Write `media/folders.ndjson` and `media/index.ndjson`, and gather the files. */
export async function writeMediaParts(args: MediaArgs): Promise<MediaWritten> {
  await writeFolders(args);
  const media = coreTable(args.dialect, "media");
  const records = args.writer.lines({
    description: { kind: "media-index" },
    pathOf: () => MEDIA_INDEX_PATH,
    whole: true,
  });
  const files = new Map<string, ArchiveMediaFile>();
  const missing: string[] = [];
  for await (const { row, kept } of keptRows({
    ...args,
    table: "media",
    pageSize: PAGE,
  })) {
    const subject: MediaHashSubject = {
      id: String(row.id),
      filename: String(row.filename),
      size: typeof row.size === "number" ? row.size : null,
      sha256: row.sha256,
    };
    const sha256 = await sha256Of(args, subject, files);
    if (sha256 === null) missing.push(subject.id);
    const line = lineOf(media, kept, ["uploadedAt", "updatedAt"]);
    await records.add({ ...line, tags: tagsOf(line.tags), sha256 });
  }
  await records.end();
  return { files: [...files.values()], missing };
}

/**
 * The SHA-256 of the record's file as storage holds it now, adding the file
 * to `files` the first time its SHA-256 is met; `null` when storage holds no
 * file at the record's path.
 */
async function fileOf(
  args: { readonly db: ArchiveDb; readonly storage: StoredFileReading },
  subject: MediaHashSubject,
  files: Map<string, ArchiveMediaFile>
): Promise<string | null> {
  const measured = await measure(
    args.storage,
    subject.filename,
    subject.size ?? null
  );
  if (measured === null) return null;
  // A record with no fingerprint yet keeps the one just read, as the
  // background fill would have given it; one with a fingerprint keeps its
  // own, which an archive never relies on.
  if (!isContentHash(subject.sha256)) {
    await keepMediaHash(args.db, subject, measured.sha256);
  }
  if (!files.has(measured.sha256)) {
    const storage = args.storage;
    const path = subject.filename;
    files.set(measured.sha256, {
      sha256: measured.sha256,
      size: measured.size,
      // Read again at the length just measured, which the record's size may
      // understate.
      open: () => openStored(storage, path, measured.size),
    });
  }
  return measured.sha256;
}
