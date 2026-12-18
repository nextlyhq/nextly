/**
 * `/api/me/recent` — the entries and Singles the signed-in person opened
 * last in their editor.
 *
 *   GET  /api/me/recent?limit=N  their newest N items they may read now
 *                                (1 to 20, 5 when unnamed), newest first,
 *                                titled; none they may not read, titles
 *                                included
 *   POST /api/me/recent          record that they opened
 *                                `{ targetType: "entry", targetSlug, entryId }`
 *                                or `{ targetType: "single", targetSlug }`
 *
 * The person is ALWAYS the signed-in user, never a parameter. An API key is
 * refused: recent items are a person's own, and a key has none. An open is
 * recorded by the editor's own request rather than by the read that loads the
 * document, which many other screens send too.
 *
 * @module api/me-recent
 */
import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import { MAX_RECENT_PER_PERSON } from "../domains/recent-items/recent-items";
import { recentItemsService as service } from "../domains/recent-items/recent-items-service";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";

import { PRIVATE_NO_STORE_HEADERS, readCaller } from "./authenticated-read";
import { readBoundedJsonBody } from "./read-json-body";
import { respondAction, respondList } from "./response-shapes";
import { signedInPerson } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";

/** A record names one item; nothing larger is a real one. */
const MAX_BODY_BYTES = 4 * 1024;

/** How many items a read answers when it names no limit: ⌘K's empty box. */
const DEFAULT_LIMIT = 5;

/** What an open names: an entry of a collection, or a Single. */
const openedItem = z.discriminatedUnion("targetType", [
  z
    .object({
      targetType: z.literal("entry"),
      targetSlug: z.string().min(1).max(191),
      entryId: z.string().min(1).max(191),
    })
    .strict(),
  z
    .object({
      targetType: z.literal("single"),
      targetSlug: z.string().min(1).max(191),
    })
    .strict(),
]);

/** A read's limit: a whole count from 1 to the most a person keeps. */
const limitParam = z.coerce.number().int().min(1).max(MAX_RECENT_PER_PERSON);

/** The limit a read asks for, or a refusal saying what it must be. */
function limitOf(req: Request): number {
  const asked = new URL(req.url).searchParams.get("limit");
  if (asked === null) return DEFAULT_LIMIT;
  const parsed = limitParam.safeParse(asked);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message: `\`limit\` must be a whole number from 1 to ${MAX_RECENT_PER_PERSON}.`,
    });
  }
  return parsed.data;
}

export const getMyRecentItems = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have recent items");
  const limit = limitOf(req);
  // The route is answered before the REST dispatcher, which would otherwise
  // have booted the instance, so it boots it here, once the person is known
  // and before their rights are read.
  await getCachedNextly();
  const items = await service().list(await readCaller(auth), limit);
  return respondList(
    items,
    {
      total: items.length,
      page: 1,
      limit,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    },
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
});

export const postMyRecentItem = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have recent items");
  // A precondition, before the body is read or anything is written: a record
  // the session cookie authenticated must come from the site's own pages.
  const crossSite = crossSiteSessionWrite(
    req,
    req.method,
    auth,
    "me-recent-cross-site"
  );
  if (crossSite !== null) throw crossSite;
  const parsed = openedItem.safeParse(
    await readBoundedJsonBody(req, MAX_BODY_BYTES, { route: "me-recent" })
  );
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        'The body must be `{ targetType: "entry", targetSlug, entryId }` or `{ targetType: "single", targetSlug }`.',
    });
  }
  await getCachedNextly();
  await service().record(await readCaller(auth), parsed.data);
  return respondAction(
    "Recorded.",
    { recorded: true },
    {
      headers: PRIVATE_NO_STORE_HEADERS,
    }
  );
});
