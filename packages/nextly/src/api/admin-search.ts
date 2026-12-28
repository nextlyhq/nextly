/**
 * GET /api/admin-search?q=
 *
 * The entries and Singles whose title contains `q`, up to eight, best match
 * first, that the signed-in person may open (`searchAdminTitles`), as the
 * canonical `{ items, meta }` list.
 *
 * A person's session only: the search answers what one person may open, so an
 * API key, which acts for a script rather than a reader at the admin, is
 * refused, and so is a request with no session, before the text is read or
 * anything is searched.
 *
 * Caching: `private, no-store`. The answer is per reader.
 *
 * @module api/admin-search
 */

import { z } from "zod";

import {
  ADMIN_SEARCH_LIMIT,
  ADMIN_SEARCH_MAX_LENGTH,
  ADMIN_SEARCH_MIN_LENGTH,
  searchAdminTitles,
} from "../domains/admin-search/admin-search";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";

import { PRIVATE_NO_STORE_HEADERS, readCaller } from "./authenticated-read";
import { respondList } from "./response-shapes";
import { signedInPerson } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";

/** The text searched for: trimmed, and within its length bounds. */
const queryText = z
  .string()
  .trim()
  .min(
    ADMIN_SEARCH_MIN_LENGTH,
    `Type at least ${ADMIN_SEARCH_MIN_LENGTH} characters to search.`
  )
  .max(
    ADMIN_SEARCH_MAX_LENGTH,
    `Search for at most ${ADMIN_SEARCH_MAX_LENGTH} characters.`
  );

/** The text a request asks for, or a validation refusal naming what's wrong. */
function textOf(request: Request): string {
  const parsed = queryText.safeParse(
    new URL(request.url).searchParams.get("q") ?? ""
  );
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: parsed.error.issues.map(issue => ({
        path: "q",
        code: "INVALID",
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

export const getAdminSearch = withErrorHandler(async (req: Request) => {
  // The person's session first: an API key or no session is refused here,
  // before anything else is read.
  const auth = await signedInPerson(req, "search the admin");
  const q = textOf(req);
  // After the preconditions: the reads below need the services, which start
  // on first use.
  await getCachedNextly();
  const items = await searchAdminTitles(q, await readCaller(auth));
  return respondList(
    items,
    {
      total: items.length,
      page: 1,
      limit: ADMIN_SEARCH_LIMIT,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    },
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
});
