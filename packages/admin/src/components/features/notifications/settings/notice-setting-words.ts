/**
 * What the Notifications section says of a kind's email and its locks, in the
 * words a person reads beside the switches.
 *
 * @module components/features/notifications/settings/notice-setting-words
 */
import type { NoticeEmailTiming, NoticeSetting } from "./notice-settings-api";

/** How a kind's email goes, in words, beside its Email switch. */
export const EMAIL_TIMING_WORDS: Record<NoticeEmailTiming, string> = {
  immediate: "at once",
  ifUnread: "if unread after 1 hour",
  hourly: "at most hourly",
  daily: "daily summary",
};

/** Why a critical kind's last switch on cannot be turned off. */
export const CRITICAL_REASON = "Critical alerts always reach you one way";

/** Why a critical kind's In the app is locked on where the site sends no email. */
export const CRITICAL_NO_EMAIL_REASON =
  "Critical alerts always reach your Inbox while email isn't set up on this site";

/**
 * Why a critical kind's In the app is locked on where the site has turned
 * that kind's email off (such as "Email system alerts").
 */
export const CRITICAL_SITE_EMAIL_OFF_REASON =
  "Critical alerts always reach your Inbox while their email is turned off for this site";

/** What a kind that can never be emailed says in place of its Email switch. */
export const NEVER_EMAILED = "can't email this one";

/** What every kind's Email says in place of its switch where the site sends no email. */
export const EMAIL_NOT_SET_UP = "Email isn't set up on this site";

/** What a kind that can never be emailed says in place of In the app. */
export const ALWAYS_IN_APP = "always";

/**
 * What the site's own switch says beside a kind's Email, or `null` where the
 * site leaves it on: off everywhere, or off in some workflows.
 */
export function siteEmailWords(setting: NoticeSetting): string | null {
  if (setting.siteEmail === "off") return "Turned off for this site";
  if (setting.siteEmail === "partly-off")
    return "Turned off for some workflows";
  return null;
}

/** Whether a kind is never emailed: it has no timing to say. */
export function neverEmailed(setting: NoticeSetting): boolean {
  return setting.emailTiming === null;
}
