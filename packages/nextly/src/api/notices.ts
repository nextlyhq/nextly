/**
 * `/api/notices` — the signed-in person's own notices.
 *
 *   GET  /api/notices?tab=&kind=&group=&unread=&open=&done=&page=&limit=
 *                               a page, the most recently written first
 *   GET  /api/notices/count     `{ total, forYou, alerts, critical }`
 *   GET  /api/notices/kinds     the kinds the person may receive
 *   GET    /api/notices/settings  the person's notification settings
 *   PATCH  /api/notices/settings  change one kind's `{ kind, inApp?, email? }`
 *   DELETE /api/notices/settings  every kind back at its defaults
 *   POST /api/notices/read      mark `{ ids }` or `{ all: true, tab? }` read
 *   POST /api/notices/unread    mark `{ ids }` unread again
 *   POST /api/notices/done      file `{ ids }` away as Done
 *   POST /api/notices/undone    bring `{ ids }` back from Done
 *
 * `tab` is `for-you` or `alerts`, the Inbox's two tabs, or `done`, the Inbox
 * page's Done view; absent means both tabs. `done=true` is the older spelling
 * of `tab=done`. `open=true` keeps only alerts still open. `kind` keeps one
 * kind's items, and with it `group` lists the members of one of its groups
 * apart, the key a collapsed row carries. A group of a kind's live items is
 * otherwise one row, with its count. Everything added since the notices list
 * first shipped (the tabs, the counts' fields, `open`, `done`, `kind`,
 * `group`, `/kinds`, `/settings`, `/unread`, `/done`, `/undone`) is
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
import { wholeListMeta } from "../dispatcher/helpers/service-envelope";
import { NOTICE_NAME_MAX } from "../domains/notices/notice-kinds";
import {
  namesASwitch,
  NOTICE_SETTING_SWITCHES,
} from "../domains/notices/notice-settings";
import {
  NOTICE_TABS,
  type NoticesService,
  type NoticeTab,
} from "../domains/notices/notices-service";
import { siteSendsEmail } from "../domains/notices/site-sends-email";
import { NextlyError } from "../errors/nextly-error";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import { readBoundedJsonBody } from "./read-json-body";
import {
  respondAction,
  respondData,
  respondList,
  respondMutation,
  type PaginationMeta,
} from "./response-shapes";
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

/** The views a list may ask for: the Inbox's two tabs, or the Done view. */
const LIST_VIEWS = [...NOTICE_TABS, "done"] as const;

/**
 * The view a list asks for, as the service's filter says it: one of the
 * Inbox's tabs, or the Done view (`tab=done`, or the older `done=true`), or a
 * refusal. Absent means both tabs.
 */
function viewParams(params: URLSearchParams): {
  tab?: NoticeTab;
  done?: boolean;
} {
  const value = params.get("tab");
  const done = flagParam(params, "done");
  if (value === null) return done === undefined ? {} : { done };
  const view = z.enum(LIST_VIEWS).safeParse(value);
  if (!view.success) {
    throw NextlyError.invalidInput({
      message: `\`tab\` must be one of: ${LIST_VIEWS.join(", ")}.`,
    });
  }
  if (view.data !== "done") {
    return done === undefined ? { tab: view.data } : { tab: view.data, done };
  }
  // `tab=done` and `done=false` ask for two different views.
  if (done === false) {
    throw NextlyError.invalidInput({
      message: "`tab=done` cannot be read with `done=false`.",
    });
  }
  return { done: true };
}

/** A kind's key, as the kind filter names it: at most a stored kind's length. */
const kindName = z.string().min(1).max(NOTICE_NAME_MAX);

/** A group's key as the list gives it to a collapsed row: a SHA-256 digest. */
const groupName = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The kind a list is narrowed to, and with it one of its groups, or a
 * refusal: a group is always read with its kind, since a group never spans
 * two.
 */
function kindParams(params: URLSearchParams): {
  kind?: string;
  group?: string;
} {
  const kind = params.get("kind");
  const group = params.get("group");
  if (kind !== null && !kindName.safeParse(kind).success) {
    throw NextlyError.invalidInput({
      message: `\`kind\` must be a notice kind's key, at most ${NOTICE_NAME_MAX} characters.`,
    });
  }
  if (group === null) return kind === null ? {} : { kind };
  if (kind === null || !groupName.safeParse(group).success) {
    throw NextlyError.invalidInput({
      message:
        "`group` must be a group's key as the list gives it, read with its `kind`.",
    });
  }
  return { kind, group };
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
    ...viewParams(params),
    ...kindParams(params),
    unread: flagParam(params, "unread"),
    open: flagParam(params, "open"),
    page: wholeParam(params, "page"),
    limit: wholeParam(params, "limit"),
    // The signed-in person last, so nothing in the query could name another.
    userId: auth.userId,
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

/**
 * The kinds the signed-in person may receive now, each with its label and the
 * view its items are listed in: what the Inbox page's kind filter offers.
 * Decided by the rule every notices read follows, so a kind the person would
 * not be shown is never offered.
 *
 * @experimental
 */
export const getNoticeKinds = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const kinds = await service().kinds(auth.userId);
  return respondList(
    kinds,
    {
      total: kinds.length,
      page: 1,
      limit: Math.max(kinds.length, 1),
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    },
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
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

/** A change to one kind's switches: the kind, and either or both switches. */
const settingChangeBody = z
  .object({ kind: kindName, ...NOTICE_SETTING_SWITCHES })
  .strict()
  .refine(namesASwitch);

/**
 * The signed-in person's notification settings: one row per kind they may
 * receive, with their two switches, the kind's defaults, how its email goes,
 * what is locked and the site's own switch.
 *
 * `meta.emailSetUp` says whether the site can send email at all, so a screen
 * says so rather than offering Email switches that would send nothing.
 *
 * @experimental `meta.emailSetUp`, with the rest of the route.
 */
export const getNoticeSettings = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  // Asked once, and handed to the rows' rules: a critical kind's In the app
  // is held on while the site sends no email.
  const emailSetUp = await siteSendsEmail();
  const settings = await service().settingsOf(auth.userId, emailSetUp);
  // The canonical list envelope; whether the site sends email is a fact
  // about the whole list, so it travels beside the page facts.
  const meta: PaginationMeta & { emailSetUp: boolean } = {
    ...wholeListMeta(settings.length),
    emailSetUp,
  };
  return respondList(settings, meta, { headers: PRIVATE_NO_STORE_HEADERS });
});

/**
 * Change one kind's switches for the signed-in person. Refused for a kind
 * they may not receive, Email on a kind that can't be emailed, and both off
 * on a critical kind.
 *
 * @experimental
 */
export const updateNoticeSetting = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const parsed = settingChangeBody.safeParse(
    await readBoundedJsonBody(req, MAX_MARK_READ_BYTES, { route: "notices" })
  );
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        "The body must be `{ kind, inApp?, email? }`, naming at least one switch.",
    });
  }
  const { kind, ...change } = parsed.data;
  // The signed-in person, never one the body names.
  const item = await service().updateSetting(auth.userId, kind, change);
  return respondMutation("Notification setting saved.", item);
});

/**
 * "Reset to defaults": every kind back at its defaults for the signed-in
 * person.
 *
 * @experimental
 */
export const resetNoticeSettings = withErrorHandler(async (req: Request) => {
  const auth = await signedInPerson(req, "have notices");
  const reset = await service().resetSettings(auth.userId);
  return respondAction("Notification settings reset to defaults.", { reset });
});
