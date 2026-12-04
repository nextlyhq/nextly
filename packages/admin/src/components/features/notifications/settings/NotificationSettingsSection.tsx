"use client";

/**
 * Account settings › Notifications: per kind the person may receive, whether
 * its items show in their Inbox ("In the app") and whether its email is sent
 * to them ("Email"), grouped under "For you" and "Alerts".
 *
 * Each switch starts at the kind's default and saves at once, on the server,
 * for this person only; "Reset to defaults" puts every row back. Under Email,
 * how it is sent in words. A switch the person cannot change is shown locked,
 * with why: a critical kind keeps one way to reach them, and a kind that can
 * never be emailed is always in the app. Where the site has turned a kind's
 * email off, the row says so, since the person's Email alone then sends
 * nothing.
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
  CRITICAL_REASON,
  EMAIL_TIMING_WORDS,
  NEVER_EMAILED,
  neverEmailed,
  siteEmailWords,
} from "./notice-setting-words";
import type { NoticeSetting } from "./notice-settings-api";
import { NOTIFICATIONS_ANCHOR } from "./notification-settings-href";
import {
  useNoticeSettings,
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
  const rows = settings.data;
  const changed = rows.some(
    row => row.inApp !== row.defaults.inApp || row.email !== row.defaults.email
  );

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
        const group = rows.filter(row => row.tab === tab);
        return group.length === 0 ? null : (
          <SettingsGroup key={tab} heading={heading} rows={group} />
        );
      })}
      <div>
        <Button
          type="button"
          variant="outline"
          // Unavailable rather than disabled while nothing differs, so a
          // keyboard user who has just reset keeps focus here.
          aria-disabled={!changed || reset.isPending}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={() => {
            if (changed && !reset.isPending) reset.mutate();
          }}
        >
          Reset to defaults
        </Button>
      </div>
    </div>
  );
}

/** One group's table: kind, In the app, Email. */
function SettingsGroup({
  heading,
  rows,
}: {
  heading: string;
  rows: readonly NoticeSetting[];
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
          <SettingRow key={row.kind} row={row} />
        ))}
      </tbody>
    </table>
  );
}

/** One kind's row: its name, then each switch with what it says. */
function SettingRow({ row }: { row: NoticeSetting }): JSX.Element {
  const update = useUpdateNoticeSetting();
  // The change being saved, shown at once; the server's answer replaces it.
  const pending =
    update.isPending && update.variables?.kind === row.kind
      ? update.variables
      : undefined;
  const inApp = pending?.inApp ?? row.inApp;
  const email = pending?.email ?? row.email;
  // One save at a time per row: a second switch pressed while the first is
  // saving would replace the change shown and race it on the server.
  const saving = update.isPending;
  const never = neverEmailed(row);
  // "always" only where the server holds In the app on: a never-emailed
  // kind that is also critical. Any other keeps its switch.
  const alwaysInApp = never && row.locked.inApp;
  const site = siteEmailWords(row);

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
      </th>
      <td className="py-3 pr-3">
        {alwaysInApp ? (
          <LockedWord word={ALWAYS_IN_APP} label={`${row.label}: In the app`} />
        ) : (
          <SettingSwitch
            label={`${row.label}: In the app`}
            checked={inApp}
            locked={row.locked.inApp}
            saving={saving}
            onChange={value => update.mutate({ kind: row.kind, inApp: value })}
          />
        )}
      </td>
      <td className="py-3">
        {never ? (
          <LockedWord word={NEVER_EMAILED} label={`${row.label}: Email`} />
        ) : (
          <div className="flex flex-col gap-1">
            <SettingSwitch
              label={`${row.label}: Email`}
              checked={email}
              locked={row.locked.email}
              saving={saving}
              onChange={value =>
                update.mutate({ kind: row.kind, email: value })
              }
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
        )}
      </td>
    </tr>
  );
}

/**
 * A switch named by its kind and channel. Locked, it cannot be changed and
 * says why: a critical kind always reaches the person one way.
 */
function SettingSwitch({
  label,
  checked,
  locked,
  saving,
  onChange,
}: {
  label: string;
  checked: boolean;
  locked: boolean;
  /** Its row's change is being saved: pressable again once it is. */
  saving: boolean;
  onChange: (value: boolean) => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <Switch
        checked={checked}
        disabled={locked || saving}
        aria-label={label}
        onCheckedChange={onChange}
      />
      {locked ? (
        <span className="flex items-start gap-1 text-xs text-muted-foreground">
          <Lock aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
          {CRITICAL_REASON}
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
