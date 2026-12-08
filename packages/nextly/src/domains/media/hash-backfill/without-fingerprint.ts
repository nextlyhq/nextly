/**
 * A media record as a read hands it out: without the fields kept for core's
 * own use. Its name says only the first; it strips each of them.
 *
 * - `sha256`, the stored file's fingerprint, is kept for finding the records
 *   of one stored file and for the export.
 * - `thumbnail96Url`, `thumbnail320Url` and `mainColor` are the admin's own:
 *   its list rows' and tiles' thumbnails and the color a tile holds its space
 *   with. Never offered to the website, so a populated upload field, the
 *   Direct API and the public media mount do not carry them; the admin's
 *   gated mount adds them back to its own answers.
 *
 * Every read that returns stored media rows passes them through here. One
 * implementation, so the media library, a populated upload field and a
 * folder's contents can never disagree about whether a field is there.
 *
 * @module domains/media/hash-backfill/without-fingerprint
 */

/** The fields a media read never hands out. */
type StoredOnlyField =
  | "sha256"
  | "thumbnail96Url"
  | "thumbnail320Url"
  | "mainColor";

/**
 * `row` without the fields kept for core's own use. Returns a new object and
 * does not mutate.
 */
export function withoutFingerprint<T extends object>(
  row: T
): Omit<T, StoredOnlyField> {
  const {
    sha256: _fingerprint,
    thumbnail96Url: _list,
    thumbnail320Url: _tile,
    mainColor: _color,
    ...rest
  } = row as T & Partial<Record<StoredOnlyField, unknown>>;
  return rest;
}
