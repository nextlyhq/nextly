/**
 * The signed-in person's notification settings: reading them, saving one
 * kind's change, and resetting them all. The server always answers for the
 * person signed in, never for one named in the request, so these calls take
 * no user.
 *
 * Mirrors `NoticeSetting` in
 * `packages/nextly/src/domains/notices/notice-settings.ts`.
 *
 * @module components/features/notifications/settings/notice-settings-api
 */
import { protectedApi } from "@admin/lib/api/protectedApi";

import type { InboxTab } from "../notices-api";

/** When a kind's email goes, as the server names it. */
export type NoticeEmailTiming = "immediate" | "ifUnread" | "hourly" | "daily";

/** One row of the person's notification settings, as the server answers it. */
export interface NoticeSetting {
  kind: string;
  label: string;
  /** The Inbox tab its items are listed in, which the section groups by. */
  tab: InboxTab;
  critical: boolean;
  /** The person's switches now. */
  inApp: boolean;
  email: boolean;
  defaults: { inApp: boolean; email: boolean };
  /** Whether the person set either switch themselves: what Reset undoes. */
  overridden: boolean;
  /** When its email goes, or `null` for a kind that is never emailed. */
  emailTiming: NoticeEmailTiming | null;
  /** The switches the person cannot change now. */
  locked: { inApp: boolean; email: boolean };
  /**
   * Why Email is locked on, for a kind whose email always goes, in the
   * kind's own words; `null` for every other kind. Absent from a server
   * from before it was sent.
   */
  emailAlwaysReason?: string | null;
  /** The site's own switch over its email: on, off, or off in some places. */
  siteEmail: "on" | "off" | "partly-off";
  /**
   * The plugin the kind comes from, by its name and the label the admin
   * gives it, which the section lists it under; `null` for one of core's.
   * Absent from a server that predates plugins' kinds, which reads as core's.
   */
  source?: { plugin: string; label: string } | null;
}

/** The person's settings, and whether the site can send email at all. */
export interface NoticeSettings {
  rows: NoticeSetting[];
  /**
   * Whether the site has email sending set up; where it has not, no Email
   * switch sends anything. Absent from a server from before it was sent,
   * which reads as set up, as the section always assumed.
   */
  emailSetUp: boolean;
}

/** A change to one kind's switches. */
export interface NoticeSettingChange {
  kind: string;
  inApp?: boolean;
  email?: boolean;
}

export const noticeSettingsApi = {
  /** One row per kind the person may receive, and the site's email. */
  list: async (): Promise<NoticeSettings> => {
    const { items, meta } = await protectedApi.get<{
      items: NoticeSetting[];
      meta?: { emailSetUp?: boolean };
    }>("/notices/settings");
    return { rows: items, emailSetUp: meta?.emailSetUp ?? true };
  },
  /** Save one kind's change at once; answers with the row as it now stands. */
  update: async (change: NoticeSettingChange): Promise<NoticeSetting> =>
    (
      await protectedApi.patch<{ item: NoticeSetting }>(
        "/notices/settings",
        change
      )
    ).item,
  /** "Reset to defaults": every kind back at its defaults. */
  reset: (): Promise<{ reset: number }> =>
    protectedApi.delete<{ reset: number }>("/notices/settings"),
};
