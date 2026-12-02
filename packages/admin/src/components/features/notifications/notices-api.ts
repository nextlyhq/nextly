/**
 * The signed-in person's own Inbox: a page of one tab, how many are unread,
 * and marking items read or unread again. The server always answers for the person signed in,
 * never for one named in the request, so these calls take no user.
 *
 * Mirrors the notice view the notices routes answer with
 * (`packages/nextly/src/domains/notices/notices-service.ts`, `NoticeView`).
 *
 * @module components/features/notifications/notices-api
 */
import { protectedApi } from "@admin/lib/api/protectedApi";

/** One notice, written by the server in the words of its kind. */
export interface Notice {
  id: string;
  /** Namespaced by the feature that wrote it, such as `releases.stopped`. */
  kind: string;
  title: string;
  body?: string;
  subject: {
    type: string;
    id: string;
    /** Where the subject is in the admin; `null` when it has none or is gone. */
    link: string | null;
    gone: boolean;
  };
  /** When it was first written; for an alert, when the problem was first reported. */
  createdAt: string;
  /** When it was last written: a changed repeat moves it here. The list is in this order. */
  updatedAt: string;
  readAt: string | null;
  /** Its tab: `activity` is For you, `operational` an alert. */
  intent: "activity" | "operational";
  /** An alert of a critical kind: drawn as needing attention. */
  critical: boolean;
  /** When an alert was fixed; `null` while it is open, and on activity. */
  resolvedAt: string | null;
  /** When the person marked it Done. */
  doneAt: string | null;
  /** The group this row stands for and how many items it holds, or `null` for one alone. */
  group: { key: string; count: number } | null;
}

/** A page of notices, newest first. */
export interface NoticeListResponse {
  items: Notice[];
  meta: { total: number; page: number; limit: number; hasNext: boolean };
}

/**
 * The Inbox's tabs: "For you", what people did that involves the person, and
 * "Alerts", what on the site needs fixing.
 */
export type InboxTab = "for-you" | "alerts";

/**
 * The Inbox's counts, one answer for the Inbox button and both tabs: `total`
 * unread across both tabs, `forYou` unread in For you, `alerts` the alerts
 * still open (read or not), and `critical` the open alerts of a critical
 * kind, which mark the Inbox button. A group of items counts once.
 */
export interface InboxCounts {
  total: number;
  forYou: number;
  alerts: number;
  critical: number;
}

/** What marking read names: some by id, or every unread one in a tab. */
/**
 * What a mark-read names. `open` is set from the Alerts tab, which shows only
 * the open alerts, so a mark there never reaches fixed ones it did not show.
 */
export type MarkNoticesRead = { open?: boolean } & (
  | { ids: string[] }
  | { all: true; tab: InboxTab }
);

/** The items shown at once in the Inbox's popover. */
const NOTICES_PAGE_SIZE = 20;

export const noticesApi = {
  /**
   * A tab's newest items. Alerts lists only the alerts still open: a fixed
   * one leaves the popover, and is kept on the Inbox page.
   */
  list: (tab: InboxTab): Promise<NoticeListResponse> =>
    protectedApi.get<NoticeListResponse>(
      `/notices?tab=${tab}${tab === "alerts" ? "&open=true" : ""}&page=1&limit=${NOTICES_PAGE_SIZE}`
    ),
  /** The Inbox's counts: unread, unread in For you, open alerts, open critical alerts. */
  unreadCounts: (): Promise<InboxCounts> =>
    protectedApi.get<InboxCounts>("/notices/count"),
  markRead: (body: MarkNoticesRead): Promise<{ marked: number }> =>
    protectedApi.post<{ marked: number }>("/notices/read", body),
  markUnread: (body: { ids: string[] }): Promise<{ marked: number }> =>
    protectedApi.post<{ marked: number }>("/notices/unread", body),
};
