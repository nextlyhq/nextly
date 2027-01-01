/**
 * Whether two readings of a registry row's creation time are of one row.
 *
 * The Builder derives a collection's id from its slug, so a collection deleted and another made
 * under its address have the same id. When each was created is what tells them apart.
 *
 * @module domains/collections/services/creation-time
 */

/** The whole second an instant falls in, all MySQL and SQLite keep of one; NaN where it is none. */
export function creationSecond(instant: unknown): number {
  const time =
    instant instanceof Date
      ? instant.getTime()
      : typeof instant === "string"
        ? Date.parse(instant)
        : Number.NaN;
  return Math.floor(time / 1000);
}
