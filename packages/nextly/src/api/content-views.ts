/**
 * The Content panel's Views:
 *
 * - `GET /api/content-views/counts`: the numbers beside Drafts and Scheduled,
 *   `{ drafts: { count, atLeast }, scheduled: { count, atLeast } | null }`,
 *   each bounded however many types the site has; `atLeast` says the number is
 *   a floor ("N+").
 * - `GET /api/content-views/{drafts|scheduled|recent}?limit=&before=`: one page
 *   of a View, `{ items, meta }`, walked by cursor: `meta.nextBefore` is the
 *   `before` of the next page, present when there is one.
 *
 * A signed-in person's session only: the Views are their Content panel's, and
 * every read is made as them, so they are shown nothing their lists would not
 * show. Scheduled is refused, as not found, to a person who may not read
 * releases, for whom the panel does not show it.
 *
 * @module api/content-views
 */

import { z } from "zod";

import {
  CONTENT_VIEWS,
  contentViewCounts,
  contentViewPage,
  type ContentView,
} from "../domains/content-views/content-views";
import {
  DEFAULT_VIEW_PAGE_SIZE,
  MAX_VIEW_PAGE_SIZE,
} from "../domains/content-views/view-rows";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";

import { PRIVATE_NO_STORE_HEADERS, readCaller } from "./authenticated-read";
import { respondData, respondList } from "./response-shapes";
import { signedInPerson } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";

/** What a page's query may name. */
const pageQuery = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_VIEW_PAGE_SIZE)
      .default(DEFAULT_VIEW_PAGE_SIZE),
    before: z.string().min(1).max(2_000).optional(),
  })
  .strict();

/** The View or the counts a path names, or a refusal as not found. */
function targetOf(req: Request): ContentView | "counts" {
  const segments = new URL(req.url).pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  if (last === "counts") return "counts";
  const view = CONTENT_VIEWS.find(name => name === last);
  if (view === undefined) {
    throw NextlyError.notFound({
      logContext: { route: "content-views", path: last },
    });
  }
  return view;
}

/** The page a request asks for, or a refusal saying what it must be. */
function pageOf(req: Request): z.infer<typeof pageQuery> {
  const parsed = pageQuery.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message: `A View's page takes \`limit\` (a whole number from 1 to ${MAX_VIEW_PAGE_SIZE}) and \`before\` (the previous page's \`meta.nextBefore\`).`,
    });
  }
  return parsed.data;
}

export const getContentViews = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "read the Content panel's views");
  // Parsed before any read, so a malformed request costs nothing.
  const target = targetOf(req);
  const page = target === "counts" ? undefined : pageOf(req);
  // Answered before the REST dispatcher, which would otherwise have booted
  // the instance, so it boots it here, once the person is known.
  await getCachedNextly();
  const caller = await readCaller(auth);
  if (target === "counts" || page === undefined) {
    return respondData(
      { ...(await contentViewCounts(caller)) },
      { headers: PRIVATE_NO_STORE_HEADERS }
    );
  }
  const answered = await contentViewPage(target, caller, {
    limit: page.limit,
    ...(page.before === undefined ? {} : { before: page.before }),
  });
  if (answered === null) {
    throw NextlyError.notFound({
      logContext: { route: "content-views", view: target },
    });
  }
  return respondList(
    answered.rows,
    {
      // A cursor walk: page and total describe the window returned.
      total: answered.rows.length,
      page: 1,
      limit: page.limit,
      totalPages: 1,
      hasNext: answered.next !== undefined,
      hasPrev: page.before !== undefined,
      ...(answered.next === undefined ? {} : { nextBefore: answered.next }),
      // Part of the page could not be read: the View says so.
      ...(answered.incomplete ? { incomplete: true as const } : {}),
    },
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
});
