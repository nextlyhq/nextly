import type { PaginationMeta } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

/** The furthest page a list is asked for. */
const LAST_PAGE_ASKED = 10_000;

/** One of the paging query's numbers: read from its text, with a default. */
type PageNumber = z.ZodDefault<z.ZodCoercedNumber>;

/**
 * A list route's paging query, `?page=` (from 1) and `?limit=`: `usual` a
 * page when no size is asked for, and never more than `most`. Spread into a
 * route's own query, so every list of the package pages the one way.
 */
export function pageQuery(
  most: number,
  usual: number
): { page: PageNumber; limit: PageNumber } {
  return {
    page: z.coerce.number().int().min(1).max(LAST_PAGE_ASKED).default(1),
    limit: z.coerce.number().int().min(1).max(most).default(usual),
  };
}

/**
 * A page's facts, from how many the whole list holds: how many pages there
 * are (one, for an empty list) and whether one follows or precedes this.
 */
export function pageFacts(
  total: number,
  page: number,
  limit: number
): PaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    total,
    page,
    limit,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };
}
