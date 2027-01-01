/**
 * Pagination Types
 *
 * Provides pagination response types and utilities.
 */

/**
 * Standard paginated response format.
 *
 * This interface defines the response structure returned for all
 * paginated queries.
 *
 * @template T - The type of documents in the response
 *
 * @example
 * ```typescript
 * const response: PaginatedResponse<Post> = {
 *   docs: [{ id: '1', title: 'Hello' }],
 *   totalDocs: 100,
 *   limit: 10,
 *   totalPages: 10,
 *   page: 1,
 *   pagingCounter: 1,
 *   hasPrevPage: false,
 *   hasNextPage: true,
 *   prevPage: null,
 *   nextPage: 2,
 * };
 * ```
 */
export interface PaginatedResponse<T> {
  /** Array of documents for the current page */
  docs: T[];

  /** Total number of documents matching the query */
  totalDocs: number;

  /** Maximum number of documents per page */
  limit: number;

  /** Total number of pages available */
  totalPages: number;

  /** Current page number (1-indexed) */
  page: number;

  /**
   * Index of the first document on the current page (1-indexed).
   * For example, on page 2 with limit 10, pagingCounter would be 11.
   */
  pagingCounter: number;

  /** Whether there is a previous page */
  hasPrevPage: boolean;

  /** Whether there is a next page */
  hasNextPage: boolean;

  /** Previous page number, or null if on the first page */
  prevPage: number | null;

  /** Next page number, or null if on the last page */
  nextPage: number | null;

  /**
   * True when the read counted no further than a cap and more entries match:
   * `totalDocs` is then the cap, a lower bound, and the paging fields come
   * from the rows counted. Absent when the total is exact.
   */
  totalCapped?: true;

  /**
   * True when the read skipped its total and ran no count: `totalDocs` is
   * then a lower bound, the rows before the page plus those read (one past
   * the page's end included), and `hasNextPage` says whether that extra row
   * came back. Absent whenever the total was counted.
   */
  totalSkipped?: true;

  /**
   * The rows the query returned, before the read's hooks had them. Set by the
   * reads that page from where their last row read stood (the translation
   * queue's), and absent on every other read.
   */
  rowsRead?: RowsRead;
}

/**
 * The rows a list read's query returned, before its hooks had them. `docs` is
 * what the hooks hand back, which a hook that reorders or drops rows changes,
 * so a read that pages from where its last row read stood is told these
 * instead: no hook moves where its next page starts.
 */
export interface RowsRead {
  /** How many rows the query returned. */
  count: number;
  /**
   * The last of them in the read's own order, by its id and by the time the
   * read was sorted on, each as the adapter gave it. Absent where the query
   * returned no row.
   */
  last?: { id: unknown; updatedAt: unknown };
}

/**
 * Options for building a paginated response.
 */
export interface BuildPaginatedResponseOptions {
  /** Total number of documents matching the query (before pagination) */
  total: number;

  /** Current page number (1-indexed) */
  page: number;

  /** Number of documents per page */
  limit: number;

  /**
   * Whether the read skipped its total, `total` being a lower bound then. The page is the one asked for:
   * an empty page past the end proves nothing of where the last one is, and bringing it back to page 1, as
   * a total of 0 would, leaves a reader no way back to the pages there are.
   */
  totalSkipped?: boolean;

  /**
   * Where the read started, when it named an offset rather than a page. The
   * paging fields then follow the offset: the first row's position, and
   * whether rows lie before it or after the rows returned. `page` is the page
   * the first row falls on.
   */
  offset?: number;
}

/**
 * Default pagination values.
 */
export const PAGINATION_DEFAULTS = {
  /** Default page number */
  page: 1,

  /** Default number of documents per page */
  limit: 10,

  /** Maximum allowed limit to prevent abuse */
  maxLimit: 500,
} as const;

/**
 * Builds a complete paginated response from documents and pagination options.
 *
 * This utility function calculates all pagination metadata fields
 * based on the total count, current page, and limit.
 *
 * @template T - The type of documents in the response
 * @param docs - Array of documents for the current page
 * @param options - Pagination options including total count, page, and limit
 * @returns Complete paginated response with all metadata fields
 *
 * @example
 * ```typescript
 * const entries = await db.select().from(posts).limit(10).offset(0);
 * const total = await db.select({ count: sql`count(*)` }).from(posts);
 *
 * const response = buildPaginatedResponse(entries, {
 *   total: Number(total[0].count),
 *   page: 1,
 *   limit: 10,
 * });
 * // Returns: { docs, totalDocs, limit, totalPages, page, pagingCounter, ... }
 * ```
 */
export function buildPaginatedResponse<T>(
  docs: T[],
  options: BuildPaginatedResponseOptions
): PaginatedResponse<T> {
  const { total, page, limit, offset, totalSkipped } = options;
  // Carried only when set, so an exact total's response is unchanged.
  const skipped = totalSkipped ? { totalSkipped: true as const } : {};

  if (offset !== undefined) {
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const startPage = Math.floor(offset / limit) + 1;
    const hasPrevPage = offset > 0;
    // From the window read, not from the rows returned: an afterRead hook may
    // hand back fewer or more than the database read.
    const hasNextPage = offset + limit < total;
    return {
      docs,
      totalDocs: total,
      limit,
      totalPages,
      page: startPage,
      pagingCounter: offset + 1,
      hasPrevPage,
      hasNextPage,
      prevPage: hasPrevPage ? Math.max(1, startPage - 1) : null,
      nextPage: hasNextPage ? startPage + 1 : null,
      ...skipped,
    };
  }

  // Calculate total pages (minimum 1 to avoid division issues)
  const totalPages = Math.max(1, Math.ceil(total / limit));

  // Ensure page is within valid bounds: no further than the last page, where the total was counted
  const currentPage = Math.max(
    1,
    totalSkipped ? page : Math.min(page, totalPages)
  );

  // Calculate pagingCounter (1-indexed position of first doc on current page)
  // For page 1 with limit 10, pagingCounter = 1
  // For page 2 with limit 10, pagingCounter = 11
  const pagingCounter = (currentPage - 1) * limit + 1;

  return {
    docs,
    totalDocs: total,
    limit,
    totalPages,
    page: currentPage,
    pagingCounter,
    hasPrevPage: currentPage > 1,
    hasNextPage: currentPage < totalPages,
    prevPage: currentPage > 1 ? currentPage - 1 : null,
    nextPage: currentPage < totalPages ? currentPage + 1 : null,
    ...skipped,
  };
}

/**
 * The rows a read's query returned, as it returned them ({@link RowsRead}),
 * read off the rows before any hook has them.
 *
 * @param rows - The rows the query returned, in its own order
 * @returns How many there are, and where the last of them stands
 */
export function rowsReadOf(rows: readonly Record<string, unknown>[]): RowsRead {
  const last = rows[rows.length - 1];
  return {
    count: rows.length,
    ...(last === undefined
      ? {}
      : {
          last: { id: last.id, updatedAt: last.updatedAt ?? last.updated_at },
        }),
  };
}

/**
 * Clamps a limit value to be within valid bounds.
 *
 * @param limit - The requested limit value
 * @param maxLimit - Maximum allowed limit (default: 500)
 * @returns Clamped limit value between 1 and maxLimit
 */
export function clampLimit(
  limit: number,
  maxLimit: number = PAGINATION_DEFAULTS.maxLimit
): number {
  return Math.max(1, Math.min(limit, maxLimit));
}

/**
 * Calculates the SQL OFFSET value for pagination.
 *
 * @param page - Current page number (1-indexed)
 * @param limit - Number of documents per page
 * @returns Offset value for SQL query
 */
export function calculateOffset(page: number, limit: number): number {
  return (Math.max(1, page) - 1) * limit;
}
