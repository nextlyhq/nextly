/**
 * Direct API `nextly.notices.*` — a person's own notices, from server code.
 *
 * The same reads and writes as `/api/notices`, for code running in the
 * server process. REST takes the person from the session; here the caller
 * names them, because the Direct API is a trusted in-process caller that acts
 * for whoever it says it is acting for — a route handler passes the signed-in
 * user, a job the user it is notifying.
 *
 * Writing notices is not here: a notice is written by the feature that owns
 * its kind, through the notices service, inside the change it reports.
 *
 * @module direct-api/namespaces/notices
 */
import { z } from "zod";

import { container } from "../../di/container";
import {
  toPaginationMeta,
  wholeListMeta,
} from "../../dispatcher/helpers/service-envelope";
import {
  namesASwitch,
  NOTICE_SETTING_SWITCHES,
  type NoticeSetting,
  type NoticeSettingChange,
} from "../../domains/notices/notice-settings";
import type {
  InboxCounts,
  NoticesService,
  NoticeTab,
  NoticeView,
  ReceivableNoticeKind,
} from "../../domains/notices/notices-service";
import { NextlyError } from "../../errors/nextly-error";
import type { ListResult, MutationResult } from "../types/shared";

export interface NoticesNamespace {
  /**
   * A page of this person's notices, the most recently written first, as
   * `{ items, meta }`. `tab` (experimental) narrows it to the Inbox's "For
   * you" or "Alerts"; `open` (experimental) to alerts still open; `done`
   * (experimental) lists the Done ones instead. A kind's live items of one
   * group are one row, with their count. `kind` (experimental) keeps one
   * kind's items, a kind the person may not see reading as empty; with it,
   * `group` (experimental) lists the members of one of its groups apart, by
   * the key a collapsed row carries.
   */
  find(args: {
    userId: string;
    tab?: NoticeTab;
    kind?: string;
    group?: string;
    unread?: boolean;
    open?: boolean;
    done?: boolean;
    page?: number;
    limit?: number;
  }): Promise<ListResult<NoticeView>>;
  /**
   * How many notices this person has, or how many are unread, in both tabs
   * or, with `tab` (experimental), in one; with `kind` (experimental), of
   * one kind.
   */
  count(args: {
    userId: string;
    tab?: NoticeTab;
    kind?: string;
    unread?: boolean;
    open?: boolean;
  }): Promise<number>;
  /**
   * The kinds this person may receive now, each with its label and the tab
   * its items are listed in: what the Inbox page's kind filter offers.
   *
   * @experimental
   */
  kinds(args: { userId: string }): Promise<ReceivableNoticeKind[]>;
  /**
   * This person's notification settings: per kind they may receive, whether
   * its items show in their Inbox and whether its email is sent to them.
   *
   * @experimental
   */
  settings: {
    /**
     * One row per kind they may receive, with their two switches, in the
     * list envelope, on one page.
     */
    get(args: { userId: string }): Promise<ListResult<NoticeSetting>>;
    /**
     * Change one kind's switches. Refused for a kind they may not receive,
     * Email on a kind that can't be emailed, and both off on a critical kind.
     */
    update(
      args: { userId: string; kind: string } & NoticeSettingChange
    ): Promise<MutationResult<NoticeSetting>>;
    /** Every kind back at its defaults. */
    reset(args: { userId: string }): Promise<MutationResult<{ reset: number }>>;
  };
  /**
   * The Inbox's counts in one answer: unread in both tabs and in For you,
   * the open alerts, and the open critical ones.
   *
   * @experimental
   */
  counts(args: { userId: string }): Promise<InboxCounts>;
  /**
   * Mark this person's notices read: the ones named, or all of them, in both
   * tabs or, with `tab` (experimental), in one.
   */
  markRead(
    args: {
      userId: string;
      /** Only the open alerts, the view the person was shown. @experimental */
      open?: boolean;
    } & ({ ids: string[] } | { all: true; tab?: NoticeTab })
  ): Promise<MutationResult<{ marked: number }>>;
  /**
   * Make this person's named notices unread again.
   *
   * @experimental
   */
  markUnread(args: {
    userId: string;
    ids: string[];
  }): Promise<MutationResult<{ marked: number }>>;
  /**
   * File this person's named notices away as Done. An alert still open is
   * refused, and the whole call with it.
   *
   * @experimental
   */
  markDone(args: {
    userId: string;
    ids: string[];
  }): Promise<MutationResult<{ marked: number }>>;
  /**
   * Bring this person's named Done notices back to their tab.
   *
   * @experimental
   */
  markUndone(args: {
    userId: string;
    ids: string[];
  }): Promise<MutationResult<{ marked: number }>>;
}

/** A mark's message, in the words every notices mark answers with. */
function marked(n: number, what: string): string {
  return n === 1 ? `1 notice ${what}.` : `${n} notices ${what}.`;
}

function service(): NoticesService {
  return container.get<NoticesService>("noticesService");
}

/** A Direct API change past its person and kind: one or both switches. */
const SETTING_CHANGE = z
  .object(NOTICE_SETTING_SWITCHES)
  .strict()
  .refine(namesASwitch);

export function createNoticesNamespace(): NoticesNamespace {
  return {
    find: async args => {
      const page = await service().find(args);
      return {
        items: page.rows,
        meta: toPaginationMeta({
          total: page.total,
          page: page.page,
          limit: page.limit,
          totalPages: Math.ceil(page.total / page.limit),
        }),
      };
    },
    count: args => service().count(args),
    kinds: args => service().kinds(args.userId),
    settings: {
      get: async args => {
        const items = await service().settingsOf(args.userId);
        return { items, meta: wholeListMeta(items.length) };
      },
      update: async ({ userId, kind, ...change }) => {
        // Checked whole, as REST checks the same body: a change naming no
        // switch, or carrying anything but the two switches as booleans, is
        // refused rather than saved in part.
        const parsed = SETTING_CHANGE.safeParse(change);
        if (!parsed.success) {
          throw NextlyError.invalidInput({
            message:
              "A notification setting change is `{ userId, kind, inApp?, email? }`, naming at least one switch as true or false.",
            logContext: { kind },
          });
        }
        return {
          message: "Notification setting saved.",
          item: await service().updateSetting(userId, kind, parsed.data),
        };
      },
      reset: async args => ({
        message: "Notification settings reset to defaults.",
        item: { reset: await service().resetSettings(args.userId) },
      }),
    },
    counts: args => service().counts(args.userId),
    // The mutation envelope every Direct API write returns.
    markRead: async args => {
      const n = await service().markRead(args);
      return { message: marked(n, "marked read"), item: { marked: n } };
    },
    markUnread: async args => {
      const n = await service().markUnread(args);
      return { message: marked(n, "marked unread"), item: { marked: n } };
    },
    markDone: async args => {
      const n = await service().markDone(args);
      return { message: marked(n, "marked done"), item: { marked: n } };
    },
    markUndone: async args => {
      const n = await service().markUndone(args);
      return {
        message: marked(n, "moved back to the Inbox"),
        item: { marked: n },
      };
    },
  };
}
