/**
 * How many ids one statement of the trash binds: a long list read in one
 * `IN` would pass a driver's limit on bound values (PostgreSQL's 65,535), so
 * every read by a list of ids goes in parts of this many.
 *
 * @module domains/trash/id-chunks
 */

/** The most ids one statement binds. */
export const ID_CHUNK = 200;

/** `ids` in parts of at most {@link ID_CHUNK}. */
export function idChunks<T>(ids: readonly T[]): T[][] {
  const parts: T[][] = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    parts.push(ids.slice(at, at + ID_CHUNK));
  }
  return parts;
}
