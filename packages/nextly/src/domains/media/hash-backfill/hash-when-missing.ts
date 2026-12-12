/**
 * A media record's fingerprint when something needs it now.
 *
 * Records stored before fingerprints existed get theirs from the background
 * fill (`backfill-job`), which may not have reached a given record yet. A
 * caller that needs the fingerprint at once, to find the records that share
 * one stored file, say, asks here: the record's own when it has one,
 * otherwise the hash of what storage holds, kept on the record so the next
 * caller does not read the file again.
 *
 * Not an archive's key. The record's own value is answered without reading
 * storage, and after a rollback to an earlier release and a Replace there
 * it can describe the file the record held before. A writer that stores
 * files by their fingerprint, such as an export, hashes the bytes it writes
 * and never trusts this answer for them. The background fill reads and
 * keeps the fingerprint with the same two steps (`hashOfRecordFile`,
 * `keepMediaHash`), so the two can never give one file two fingerprints.
 *
 * @module domains/media/hash-backfill/hash-when-missing
 */
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";

import {
  hashOfStoredFile,
  isContentHash,
  type StoredFileReading,
} from "./content-hash";

/** What a fingerprint is looked up from: the record's id, file and own value. */
export interface MediaHashSubject {
  id: string;
  /** The stored path of the record's file, as the record names it. */
  filename: string;
  /** The byte count the record says is stored, which caps the read. */
  size?: number | null;
  sha256?: unknown;
}

/** The database the fingerprint is kept in and the storage the file is in. */
/** The one write the fingerprint needs: an update of the media table. */
export interface MediaHashWriter {
  update(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<unknown>;
}

export interface MediaHashDeps extends MediaHashTiming {
  db: MediaHashWriter;
  storage: StoredFileReading;
}

/** When a read of a record's file must be done, and by which clock. */
export interface MediaHashTiming {
  /** When the read must be done, in epoch ms (`hashOfStoredFile`). */
  deadline?: number;
  /** The wall clock the deadline is judged by. */
  clock?: () => number;
}

/**
 * The fingerprint of the file a record names, as storage holds it, read
 * with the record's size as its cap; `null` when storage holds nothing
 * there. Reads only: a failure here is the storage's.
 */
export function hashOfRecordFile(
  storage: StoredFileReading,
  item: MediaHashSubject,
  timing: MediaHashTiming = {}
): Promise<string | null> {
  return hashOfStoredFile(storage, item.filename, {
    ...(typeof item.size === "number" ? { size: item.size } : {}),
    ...(timing.deadline === undefined ? {} : { deadline: timing.deadline }),
    ...(timing.clock === undefined ? {} : { clock: timing.clock }),
  });
}

/**
 * Keep `hash` on the record while it still names the file that was read and
 * still has no fingerprint, so a Replace or an upload that wrote one in the
 * meantime keeps its own. Writes only: a failure here is the database's.
 */
export async function keepMediaHash(
  db: MediaHashWriter,
  item: MediaHashSubject,
  hash: string
): Promise<void> {
  await db.update(
    "media",
    { sha256: hash },
    {
      and: [
        { column: "id", op: "=", value: item.id },
        { column: "filename", op: "=", value: item.filename },
        { column: "sha256", op: "IS NULL" },
      ],
    }
  );
}

/**
 * The record's fingerprint: its own when it has one, otherwise that of the
 * file storage holds, kept on the record (`keepMediaHash`). `null` when
 * storage holds no file at the record's path, with nothing written, so the
 * caller can say the file is missing instead of storing a hash of nothing.
 */
export async function mediaHashWhenMissing(
  deps: MediaHashDeps,
  item: MediaHashSubject
): Promise<string | null> {
  if (isContentHash(item.sha256)) return item.sha256;
  const hash = await hashOfRecordFile(deps.storage, item, deps);
  if (hash === null) return null;
  await keepMediaHash(deps.db, item, hash);
  return hash;
}
