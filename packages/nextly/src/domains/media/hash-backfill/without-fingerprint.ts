/**
 * A media record as a read hands it out: without the fields kept for core's
 * own use. Its name says only the first; it strips each of them.
 *
 * - `sha256`, the stored file's fingerprint, is kept for finding the records
 *   of one stored file and for the export.
 * - `thumbnail96Url`, `thumbnail320Url` and `mainColor` are the admin's own:
 *   its list rows' and tiles' thumbnails and the color a tile holds its space
 *   with. Never offered to the website, so a populated upload field, the
 *   Direct API, the public media mount and a media event's payload do not
 *   carry them; the admin's gated mount adds them back to its own answers.
 *
 * Every read that returns stored media rows passes them through here. One
 * implementation, so the media library, a populated upload field and a
 * folder's contents can never disagree about whether a field is there.
 *
 * @module domains/media/hash-backfill/without-fingerprint
 */

/** The admin's own media fields, as a read names them. */
type AdminOnlyField = "thumbnail96Url" | "thumbnail320Url" | "mainColor";

/** The fields a media read never hands out. */
type StoredOnlyField = "sha256" | AdminOnlyField;

/**
 * The admin's own fields, by the name a read gives them and by their column's
 * name, which a row read raw carries instead.
 */
const ADMIN_ONLY_KEYS = [
  "thumbnail96Url",
  "thumbnail320Url",
  "mainColor",
  "thumbnail_96_url",
  "thumbnail_320_url",
  "main_color",
] as const;

/**
 * `row` without the admin's own media fields, in either spelling: what every
 * media answer outside the admin's gated mount, and every media event's
 * payload, carries. Returns a new object and does not mutate.
 */
export function withoutAdminMediaFields<T extends object>(
  row: T
): Omit<T, AdminOnlyField> {
  const dropped = new Set<string>(ADMIN_ONLY_KEYS);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => !dropped.has(key))
  ) as Omit<T, AdminOnlyField>;
}

/**
 * `row` without the fields kept for core's own use: its fingerprint and the
 * admin's own fields. Returns a new object and does not mutate.
 */
export function withoutFingerprint<T extends object>(
  row: T
): Omit<T, StoredOnlyField> {
  const { sha256: _fingerprint, ...rest } = withoutAdminMediaFields(
    row
  ) as Omit<T, AdminOnlyField> & { sha256?: unknown };
  return rest as Omit<T, StoredOnlyField>;
}
