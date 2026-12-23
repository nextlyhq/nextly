"use client";

/**
 * Account settings › Notifications: per kind the person may receive, whether
 * its items show in their Inbox ("In the app") and whether its email is sent
 * to them ("Email"), grouped under "For you" and "Alerts".
 *
 * Each switch starts at the kind's default and saves at once, on the server,
 * for this person only; "Reset to defaults" puts every row back. Under Email,
 * how it is sent in words. A switch the person cannot change is shown locked,
 * with why: a critical kind keeps one way to reach them, and always reaches
 * their Inbox where the site sends no email; a kind that can never be
 * emailed is always in the app. Where the site has turned a kind's
 * email off, the row says so, since the person's Email alone then sends
 * nothing. Where the site has no email sending set up at all, each kind's
 * Email says so in place of its switch.
 *
 * Reached by its address, `/admin/account#notifications`, from the Inbox's
 * "Settings" and the Inbox page's "Notification settings".
 *
 * @module components/features/notifications/settings/NotificationSettingsSection
 */
import { Button, Switch } from "@nextlyhq/ui";
import { Lock } from "lucide-react";
import type { JSX } from "react";
import { useEffect, useRef } from "react";

import type { InboxTab } from "../notices-api";

import {
  ALWAYS_IN_APP,
  CRITICAL_NO_EMAIL_REASON,
  CRITICAL_REASON,
  CRITICAL_SITE_EMAIL_OFF_REASON,
  EMAIL_NOT_SET_UP,
  EMAIL_TIMING_WORDS,
  NEVER_EMAILED,
  neverEmailed,
  siteEmailWords,
} from "./notice-setting-words";
import type { NoticeSetting, NoticeSettingChange } from "./notice-settings-api";
import { NOTIFICATIONS_ANCHOR } from "./notification-settings-href";
import {
  useNoticeSettingSaving,
  useNoticeSettings,
  useNoticeSettingsResetting,
  useResetNoticeSettings,
  useUpdateNoticeSetting,
} from "./useNoticeSettings";

/** Each group's heading, in the order the section shows them. */
const GROUPS: ReadonlyArray<{ tab: InboxTab; heading: string }> = [
  { tab: "for-you", heading: "For you" },
  { tab: "alerts", heading: "Alerts" },
];

export function NotificationSettingsSection(): JSX.Element {
  const settings = useNoticeSettings();
  const reset = useResetNoticeSettings();
  const saving = useNoticeSettingSaving();
  // Any Reset still out, this mount's or one sent before it.
  const resetting = useNoticeSettingsResetting();
  const anchor = useRef<HTMLDivElement>(null);

  // Opened by its address from the Inbox's links: brought into view once
  // its rows are drawn, as a browser does for an anchor on a page it loads.
  const drawn = settings.data !== undefined;
  useEffect(() => {
    if (!drawn) return;
    if (window.location.hash === `#${NOTIFICATIONS_ANCHOR}`) {
      anchor.current?.scrollIntoView({ block: "start" });
    }
  }, [drawn]);

  if (settings.data === undefined) {
    return settings.isError ? (
      <p role="alert" className="text-sm text-destructive">
        Your notification settings could not be loaded.
      </p>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }
  const { rows, emailSetUp } = settings.data;
  // Whether any choice is the person's own, even one a later default now
  // matches: Reset is what puts it back to following the defaults.
  const changed = rows.some(row => row.overridden);
  // Never alongside a row's save: one landing after Reset would bring its
  // choice back, and one starting during it would be undone by it.
  const resetUnavailable = !changed || resetting || saving;

  return (
    <div
      ref={anchor}
      id={NOTIFICATIONS_ANCHOR}
      className="flex scroll-mt-20 flex-col gap-6"
    >
      <p className="text-sm text-muted-foreground">
        Choose, for each kind, what reaches you in the app and by email. Changes
        save at once.
      </p>
      {GROUPS.map(({ tab, heading }) => {
        // Core's own kinds; a plugin's are listed under the plugin below.
        const group = rows.filter(row => row.tab === tab && !row.source);
        return group.length === 0 ? null : (
          <SettingsGroup
            key={tab}
            heading={heading}
            rows={group}
            resetting={resetting}
            emailSetUp={emailSetUp}
          />
        );
      })}
      {pluginGroups(rows).map(({ plugin, heading, rows: group }) => (
        <SettingsGroup
          key={`plugin:${plugin}`}
          heading={heading}
          rows={group}
          resetting={resetting}
          emailSetUp={emailSetUp}
          showTab
        />
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          // Unavailable rather than disabled while nothing differs, so a
          // keyboard user who has just reset keeps focus here.
          aria-disabled={resetUnavailable}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={() => {
            if (!resetUnavailable) reset.mutate();
          }}
        >
          Reset to defaults
        </Button>
      </div>
    </div>
  );
}

/**
 * Each plugin's kinds, under the plugin's name, in the order the plugins'
 * kinds first appear: For-you kinds before alerts within each.
 */
function pluginGroups(
  rows: readonly NoticeSetting[]
): { plugin: string; heading: string; rows: NoticeSetting[] }[] {
  const groups = new Map<
    string,
    { plugin: string; heading: string; rows: NoticeSetting[] }
  >();
  for (const { tab } of GROUPS) {
    for (const row of rows) {
      if (!row.source || row.tab !== tab) continue;
      const group = groups.get(row.source.plugin) ?? {
        plugin: row.source.plugin,
        heading: row.source.label,
        rows: [],
      };
      group.rows.push(row);
      groups.set(row.source.plugin, group);
    }
  }
  return [...groups.values()];
}

/** The tab a row's items are listed in, as its group's heading names it. */
const TAB_HEADING = new Map(GROUPS.map(({ tab, heading }) => [tab, heading]));

/** One group's table: kind, In the app, Email. */
function SettingsGroup({
  heading,
  rows,
  resetting,
  emailSetUp,
  showTab = false,
}: {
  heading: string;
  rows: readonly NoticeSetting[];
  /** "Reset to defaults" is being saved: every row waits for it. */
  resetting: boolean;
  /** The site can send email: without it, no row offers an Email switch. */
  emailSetUp: boolean;
  /** Say beside each kind which tab it is listed in: a plugin's group mixes them. */
  showTab?: boolean;
}): JSX.Element {
  return (
    <table className="w-full table-fixed border-collapse text-sm">
      <caption className="pb-2 text-left text-sm font-semibold text-foreground">
        {heading}
      </caption>
      <thead>
        <tr className="border-b border-border text-left text-xs text-muted-foreground">
          <th scope="col" className="w-1/2 py-2 pr-3 font-medium">
            Kind
          </th>
          <th scope="col" className="w-1/4 py-2 pr-3 font-medium">
            In the app
          </th>
          <th scope="col" className="w-1/4 py-2 font-medium">
            Email
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <SettingRow
            key={row.kind}
            row={row}
            resetting={resetting}
            emailSetUp={emailSetUp}
            showTab={showTab}
          />
        ))}
      </tbody>
    </table>
  );
}

/** One kind's row: its name, then each switch with what it says. */
function SettingRow({
  row,
  resetting,
  emailSetUp,
  showTab,
}: {
  row: NoticeSetting;
  resetting: boolean;
  emailSetUp: boolean;
  showTab: boolean;
}): JSX.Element {
  const shown = useShownSetting(row, resetting);
  return (
    <tr className="border-b border-border align-top last:border-b-0">
      <th
        scope="row"
        className="py-3 pr-3 text-left font-normal text-foreground"
      >
        {row.label}
        {row.critical ? (
          <span className="ml-1 text-xs text-muted-foreground">(critical)</span>
        ) : null}
        {showTab ? (
          <span className="ml-1 text-xs text-muted-foreground">
            ({TAB_HEADING.get(row.tab)})
          </span>
        ) : null}
      </th>
      <td className="py-3 pr-3">
        <InAppCell row={row} shown={shown} emailSetUp={emailSetUp} />
      </td>
      <td className="py-3">
        <EmailCell row={row} shown={shown} emailSetUp={emailSetUp} />
      </td>
    </tr>
  );
}

/** A row's switches as shown, and how a press saves one. */
interface ShownSetting {
  inApp: boolean;
  email: boolean;
  /** The row's change is being saved: its switches ignore presses until it is. */
  saving: boolean;
  save: (change: Omit<NoticeSettingChange, "kind">) => void;
}

/**
 * The row's switches with the change being saved shown at once; the
 * server's answer replaces it. One save at a time per row, and none while
 * Reset saves: a second switch pressed while the first is saving would
 * replace the change shown and race it on the server.
 */
function useShownSetting(row: NoticeSetting, resetting: boolean): ShownSetting {
  const update = useUpdateNoticeSetting();
  const pending = update.isPending ? update.variables : undefined;
  return {
    inApp: pending?.inApp ?? row.inApp,
    email: pending?.email ?? row.email,
    // Reset being saved holds every row: a change made meanwhile could land
    // before it and be undone, or after it and bring a choice back.
    saving: update.isPending || resetting,
    save: change => update.mutate({ kind: row.kind, ...change }),
  };
}

/**
 * Why a kind's In the app is locked on, in words: where the site sends no
 * email, or has turned this kind's email off, a critical kind is locked on
 * for that reason, not because its Email is off.
 */
function inAppLockReason(row: NoticeSetting, emailSetUp: boolean): string {
  if (!row.critical) return CRITICAL_REASON;
  if (!emailSetUp) return CRITICAL_NO_EMAIL_REASON;
  if (row.siteEmail === "off") return CRITICAL_SITE_EMAIL_OFF_REASON;
  return CRITICAL_REASON;
}

/**
 * In the app: a switch, or "always" only where the server holds it on, a
 * never-emailed kind that is also critical. Any other keeps its switch.
 */
function InAppCell({
  row,
  shown,
  emailSetUp,
}: {
  row: NoticeSetting;
  shown: ShownSetting;
  emailSetUp: boolean;
}): JSX.Element {
  const label = `${row.label}: In the app`;
  if (neverEmailed(row) && row.locked.inApp) {
    return <LockedWord word={ALWAYS_IN_APP} label={label} />;
  }
  return (
    <SettingSwitch
      label={label}
      checked={shown.inApp}
      // The server decides the lock; only its words are chosen here.
      locked={row.locked.inApp}
      reason={inAppLockReason(row, emailSetUp)}
      saving={shown.saving}
      onChange={value => shown.save({ inApp: value })}
    />
  );
}

/**
 * Email: a switch with how it is sent and the site's own say, or "can't", or
 * that the site sends no email at all.
 */
function EmailCell({
  row,
  shown,
  emailSetUp,
}: {
  row: NoticeSetting;
  shown: ShownSetting;
  emailSetUp: boolean;
}): JSX.Element {
  const label = `${row.label}: Email`;
  if (neverEmailed(row)) {
    return <LockedWord word={NEVER_EMAILED} label={label} />;
  }
  // No switch where the site cannot send email: one would save a choice that
  // sends nothing. Plain words in each row's own cell, so the cell reads on
  // its own under its column, as "can't email this one" does.
  if (!emailSetUp) {
    return (
      <span className="text-xs text-muted-foreground">{EMAIL_NOT_SET_UP}</span>
    );
  }
  const site = siteEmailWords(row);
  return (
    <div className="flex flex-col gap-1">
      <SettingSwitch
        label={label}
        checked={shown.email}
        locked={row.locked.email}
        // A kind whose email always goes says why in its own words.
        reason={row.emailAlwaysReason ?? CRITICAL_REASON}
        saving={shown.saving}
        onChange={value => shown.save({ email: value })}
      />
      {row.emailTiming === null ? null : (
        <span className="text-xs text-muted-foreground">
          {EMAIL_TIMING_WORDS[row.emailTiming]}
        </span>
      )}
      {site === null ? null : (
        <span className="text-xs text-muted-foreground">{site}</span>
      )}
    </div>
  );
}

/**
 * A switch named by its kind and channel. Locked, it cannot be changed and
 * says why: a critical kind always reaches the person one way, unless its
 * row gives a reason of its own.
 */
function SettingSwitch({
  label,
  checked,
  locked,
  reason = CRITICAL_REASON,
  saving,
  onChange,
}: {
  label: string;
  checked: boolean;
  locked: boolean;
  /** Why it is locked, said beside it. */
  reason?: string;
  /** Its row's change is being saved: it takes presses again once it is. */
  saving: boolean;
  onChange: (value: boolean) => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <Switch
        checked={checked}
        disabled={locked}
        // Unavailable rather than disabled while its row saves, so the
        // switch just pressed keeps keyboard focus, as Reset does.
        aria-disabled={saving}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        aria-label={label}
        onCheckedChange={value => {
          if (!saving) onChange(value);
        }}
      />
      {locked ? (
        <span className="flex items-start gap-1 text-xs text-muted-foreground">
          <Lock aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
          {reason}
        </span>
      ) : null}
    </div>
  );
}

/** A channel a kind's rules fix, said in words, with no switch to press. */
function LockedWord({
  word,
  label,
}: {
  word: string;
  label: string;
}): JSX.Element {
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <Lock aria-hidden="true" className="h-3 w-3 shrink-0" />
      {/* Named by its kind and channel for a screen reader, as a switch is. */}
      <span className="sr-only">{label}: </span>
      {word}
    </span>
  );
}
