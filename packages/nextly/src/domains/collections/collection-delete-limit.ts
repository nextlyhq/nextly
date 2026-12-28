/**
 * The most collections one request deletes together.
 *
 * A together delete is judged and applied whole, so a request naming more is
 * refused before anything is read. The admin's collections list stops a
 * selection at this same number, so a person is told where the selection
 * stops rather than after they press Delete, and the two never disagree.
 *
 * @module domains/collections/collection-delete-limit
 */
export const COLLECTION_DELETE_LIMIT = 500;
