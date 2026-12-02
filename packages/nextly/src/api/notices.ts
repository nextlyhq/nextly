/**
 * `/api/notices` — the signed-in person's own notices.
 *
 *   GET  /api/notices?tab=&unread=&open=&done=&page=&limit=
 *                               a page, the most recently written first
 *   GET  /api/notices/count     `{ total, forYou, alerts, critical }`
 *   POST /api/notices/read      mark `{ ids }` or `{ all: true, tab? }` read
 *   POST /api/notices/unread    mark `{ ids }` unread again
 *   POST /api/notices/done      file `{ ids }` away as Done
 *   POST /api/notices/undone    bring `{ ids }` back from Done
 *
 * `tab` is `for-you` or `alerts`, the Inbox's two tabs; absent means both.
 * `open=true` keeps only alerts still open; `done=true` lists the Done items
 * in place of the tabs. A group of a kind's live items is one row, with its
 * count. Everything added since the notices list first shipped (the tabs, the
 * counts' fields, `open`, `done`, `/unread`, `/done`, `/undone`) is
 * experimental until the Inbox is complete.
 *
 * The person is ALWAYS the signed-in user, never a parameter, so nobody can
 * read or mark another person's notices however the request is written. An API
 * key is refused: notices are a person's own inbox in the admin, and a key has
 * no inbox.
 *
 * @module api/notices
 */
import { z } from "zod";

import { container } from "../di";
import {
  NOTICE_TABS,
  type NoticesService,
  type NoticeTab,
} from "../domains/notices/notices-service";
import { NextlyError } from "../errors/nextly-error";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { readBoundedJsonBody } from "./read-json-body";
import { respondAction, respondData, respondList } from "./response-shapes";
import { signedInPerson } from "./signed-in-person";
import { withErrorHandler } from "./with-error-handler";

/** A mark-read body is a list of ids at most; nothing larger is a real one. */
const MAX_MARK_READ_BYTES = 64 * 1024;

/** The ids a mark names; a mark-unread names nothing else. */
const markIdsBody = z
  .object({ ids: z.array(z.string().min(1)).max(500) })
  .strict();

/** One of the Inbox's tabs, as a query or a body spells it. */
const tabName = z.enum(NOTICE_TABS);

/** The ids a mark-read names, or every unread notice, in both tabs or one. */
// `open` (experimental) is the view shown, the open alerts: a row of it reads
// only the open members it stands for, and "Mark all read" only open alerts.
const markReadBody = z.union([
  markIdsBody.extend({ open: z.boolean().optional() }).strict(),
  z
    .object({
      all: z.literal(true),
      tab: tabName.optional(),
      open: z.boolean().optional(),
    })
    .strict(),
]);

function service(): NoticesService {
  return container.get<NoticesService>("noticesService");
}

/** One of the Inbox's tabs, or a refusal; absent means both. */
function tabParam(params: URLSearchParams): NoticeTab | undefined {
  const value = params.get("tab");
  if (value === null) return undefined;
  const tab = tabName.safeParse(value);
  if (!tab.success) {
    throw NextlyError.invalidInput({
      message: `\`tab\` must be one of: ${NOTICE_TABS.join(", ")}.`,
    });
  }
  return tab.data;
}

/** `name=true` or `name=false`, or a refusal; absent means not asked. */
function flagParam(params: URLSearchParams, name: string): boolean | undefined {
  const value = params.get(name);
  if (value === null) return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  throw NextlyError.invalidInput({
    message: `\`${name}\` must be true or false.`,
  });
}

/** A whole number from a query string, or a refusal naming it. */
function wholeParam(params: URLSearchParams, key: string): number | undefined {
  const value = params.get(key);
  if (value === null) return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw NextlyError.invalidInput({
      message: `\`${key}\` must be a whole number.`,
    });
  }
  return n;
}

export const getNotices = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const params = new URL(req.url).searchParams;
  const page = await service().find({
    userId: auth.userId,
    tab: tabParam(params),
    unread: flagParam(params, "unread"),
    open: flagParam(params, "open"),
    done: flagParam(params, "done"),
    page: wholeParam(params, "page"),
    limit: wholeParam(params, "limit"),
  });
  const totalPages = Math.ceil(page.total / page.limit);
  return respondList(
    page.rows,
    {
      total: page.total,
      page: page.page,
      limit: page.limit,
      totalPages,
      hasNext: page.page < totalPages,
      hasPrev: page.page > 1,
    },
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
});

/**
 * The Inbox's counts in one answer, each collapsed group once: `total`, the
 * unread items in both tabs (the Inbox button's number); `forYou`, the unread
 * part of it in For you; `alerts`, the alerts still open, read or not (the
 * Alerts tab's number); and `critical`, the open alerts of a critical kind,
 * which mark the Inbox button. The button and both tabs read this one
 * response, so they cannot disagree.
 *
 * @experimental `forYou`, `alerts` and `critical`.
 */
export const getNoticeCount = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const counts = await service().counts(auth.userId);
  // Spread into a plain record, the shape the response helper takes.
  return respondData({ ...counts }, { headers: PRIVATE_NO_STORE_HEADERS });
});

export const markNoticesRead = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const parsed = markReadBody.safeParse(
    await readBoundedJsonBody(req, MAX_MARK_READ_BYTES, { route: "notices" })
  );
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        "The body must be `{ ids: string[], open? }` or `{ all: true, tab?, open? }`, with `tab` one of: " +
        `${NOTICE_TABS.join(", ")}.`,
    });
  }
  // The signed-in person last, so no body field could ever name another.
  const marked = await service().markRead({
    ...parsed.data,
    userId: auth.userId,
  });
  return respondAction("Notices marked read.", { marked });
});

/**
 * "Mark as unread": the named notices of the signed-in person become unread
 * again. Only by id, since nobody asks for everything to be unread.
 *
 * @experimental
 */
export const markNoticesUnread = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const ids = await markIdsOf(req);
  const marked = await service().markUnread({ userId: auth.userId, ids });
  return respondAction("Notices marked unread.", { marked });
});

/** A body naming the notices a mark covers by id, or a refusal. */
async function markIdsOf(req: Request): Promise<string[]> {
  const parsed = markIdsBody.safeParse(
    await readBoundedJsonBody(req, MAX_MARK_READ_BYTES, { route: "notices" })
  );
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message: "The body must be `{ ids: string[] }`.",
    });
  }
  return parsed.data.ids;
}

/**
 * "Done": the named notices of the signed-in person are filed away. An alert
 * still open is refused, and the whole request with it: it stays until it is
 * fixed.
 *
 * @experimental
 */
export const markNoticesDone = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const ids = await markIdsOf(req);
  const marked = await service().markDone({ userId: auth.userId, ids });
  return respondAction("Notices marked done.", { marked });
});

/**
 * "Move back to Inbox": the named Done notices of the signed-in person go
 * back to their tab.
 *
 * @experimental
 */
export const markNoticesUndone = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const ids = await markIdsOf(req);
  const marked = await service().markUndone({ userId: auth.userId, ids });
  return respondAction("Notices moved back to the Inbox.", { marked });
});
