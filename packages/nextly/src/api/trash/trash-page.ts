/**
 * The pagination of a page of the trash, in the one shape every list
 * answers with (`PaginationMeta`), for REST and the Direct API alike, so the
 * two cannot answer one page two ways.
 *
 * The trash is walked by cursor, newest first: `meta.nextBefore` is the
 * `before` that reads the next page, sent only when there is one, as the
 * activity log walks its feed. `total` counts every record the caller may
 * see under the query; `page` and `totalPages` describe the window returned.
 *
 * @module api/trash/trash-page
 */
import type { TrashListPage } from "../../domains/trash/trash-service";
import type { PaginationMeta } from "../response-shapes";

export function paginationMetaOf(page: TrashListPage): PaginationMeta {
  return {
    total: page.total,
    page: 1,
    limit: page.limit,
    totalPages: 1,
    hasNext: page.nextBefore !== undefined,
    hasPrev: page.continued,
    ...(page.nextBefore === undefined ? {} : { nextBefore: page.nextBefore }),
  };
}
