/**
 * A media record as a read hands it out: without its file's fingerprint.
 *
 * `media.sha256` is kept for finding the records of one stored file and for
 * the export, not as part of the record's API shape, so every read that
 * returns stored media rows passes them through here. One implementation, so
 * the media library, a populated upload field and a folder's contents can
 * never disagree about whether the field is there.
 *
 * @module domains/media/hash-backfill/without-fingerprint
 */

/** `row` without `sha256`. Returns a new object and does not mutate. */
export function withoutFingerprint<T extends object>(
  row: T
): Omit<T, "sha256"> {
  const { sha256: _fingerprint, ...rest } = row as T & { sha256?: unknown };
  return rest;
}
