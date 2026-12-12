"use client";

/**
 * The Inbox's popover: headed "Inbox", with "Mark all read" for the tab shown,
 * two tabs, "For you" with its unread count and "Alerts" with its open alerts,
 * and each tab's newest items. Alerts lists only the alerts still open, read
 * or not: a fixed alert leaves it.
 *
 * It opens on Alerts while Alerts has unread items, and on For you otherwise,
 * since an unread alert is the likelier reason the count rose. The tab is
 * chosen once per opening, so marking items read while it is open never moves
 * the person to the other tab. Showing items marks none of them read.
 *
 * At its foot, "Open Inbox" leads to the Inbox page, where every item is
 * kept, paged and filtered, and "Settings" to the person's notification
 * settings; following either closes the popover.
 *
 * @module components/features/notifications/InboxPopover
 */
import { Button } from "@nextlyhq/ui";
import { Content, List, Root, Trigger } from "@radix-ui/react-tabs";
import type { JSX } from "react";
import { useState } from "react";

import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { cn } from "@admin/lib/utils";

import { InboxRow } from "./InboxRow";
import type { InboxCounts, InboxTab } from "./notices-api";
import { NOTIFICATION_SETTINGS_HREF } from "./settings/notification-settings-href";
import {
  tabCount,
  tabUnread,
  useMarkNoticesRead,
  useNoticeList,
  useUnreadNoticeCounts,
} from "./useNotices";

/** Each tab's name, and what it says while it holds nothing. */
const TABS: ReadonlyArray<{ tab: InboxTab; label: string; empty: string }> = [
  { tab: "for-you", label: "For you", empty: "Nothing for you right now." },
  {
    tab: "alerts",
    label: "Alerts",
    empty: "No alerts. Everything on the site is working.",
  },
];

/**
 * The tab the Inbox opens on: Alerts while it has unread items, For you
 * otherwise; `null` until this opening's counts are in, so counts kept from
 * before it opened never decide it. Counts that could not be read open For
 * you, which holds the person's own items.
 */
function openingTab(counts: {
  isPending: boolean;
  isFetching: boolean;
  data?: InboxCounts;
}): InboxTab | null {
  if (counts.isPending || counts.isFetching) return null;
  return tabUnread(counts.data, "alerts") > 0 ? "alerts" : "for-you";
}

function isInboxTab(value: string): value is InboxTab {
  return TABS.some(entry => entry.tab === value);
}

export function InboxPopover({
  headingId,
  onFollowLink,
}: {
  /** The id of the "Inbox" heading, which names the popover. */
  headingId: string;
  /** Called as an item's link is followed, so the popover can close. */
  onFollowLink: () => void;
}): JSX.Element {
  // The same counts the Inbox button draws, asked again as the popover opens.
  const counts = useUnreadNoticeCounts({ freshOnMount: true });
  const markRead = useMarkNoticesRead();
  const [chosen, setChosen] = useState<InboxTab | null>(null);
  // Decided once, the first time this opening's counts are in, and kept: a count
  // that falls as items are read must not move the person off the tab.
  const opening = openingTab(counts);
  if (chosen === null && opening !== null) setChosen(opening);
  const shown = chosen ?? opening;
  const shownUnread = shown === null ? 0 : tabUnread(counts.data, shown);
  // Unavailable rather than disabled, so a keyboard user who has just marked
  // everything read keeps focus here instead of losing it to the page.
  const nothingToMark =
    shown === null || shownUnread === 0 || markRead.isPending;

  // Never wider than the screen beside the rail (72px) it opens from, so on a
  // phone its header and the ends of its rows stay on screen.
  return (
    <div className="flex max-h-[480px] w-96 max-w-[calc(100vw-5rem)] flex-col">
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
        <h2 id={headingId} className="text-sm font-semibold">
          Inbox
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          // "Mark all read" marks the tab shown, every unread item in it,
          // including those not loaded here.
          aria-disabled={nothingToMark}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={() => {
            if (!nothingToMark && shown !== null) {
              markRead.mutate({
                all: true,
                tab: shown,
                ...(shown === "alerts" ? { open: true } : {}),
              });
            }
          }}
        >
          Mark all read
        </Button>
      </div>
      {shown === null ? (
        <p role="status" className="px-4 pb-3 text-sm text-muted-foreground">
          Loading…
        </p>
      ) : (
        <Root
          value={shown}
          onValueChange={value => {
            if (isInboxTab(value)) setChosen(value);
          }}
          className="flex min-h-0 flex-col"
        >
          <List
            aria-label="Inbox"
            className="flex gap-1 border-b border-border px-3 pb-2"
          >
            {TABS.map(({ tab, label }) => (
              <Trigger
                key={tab}
                value={tab}
                className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=active]:bg-muted data-[state=active]:text-foreground"
              >
                {label}{" "}
                <TabCount tab={tab} count={tabCount(counts.data, tab)} />
              </Trigger>
            ))}
          </List>
          {TABS.map(({ tab, empty }) => (
            <Content
              key={tab}
              value={tab}
              className="min-h-0 overflow-y-auto focus-visible:outline-none"
            >
              <InboxTabBody
                tab={tab}
                empty={empty}
                onFollowLink={onFollowLink}
              />
            </Content>
          ))}
        </Root>
      )}
      <div className="flex items-center border-t border-border px-4 py-2">
        {/* In the text's own colour, not the brand's: a site's primary
            colour is its own choice, and need not read at AA as small text. */}
        <Link
          href={ROUTES.INBOX}
          onClick={onFollowLink}
          className="rounded-sm text-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Open Inbox <span aria-hidden="true">→</span>
        </Link>
        <Link
          href={NOTIFICATION_SETTINGS_HREF}
          onClick={onFollowLink}
          className="ml-auto rounded-sm text-sm text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Settings
        </Link>
      </div>
    </div>
  );
}

/**
 * A tab's count, drawn beside its name and part of it, so the tab is named,
 * say, "For you 2 unread" or "Alerts 1 open": For you counts its unread
 * items, Alerts its alerts still open, read or not. Alerts draws its count in
 * the danger status's colors, as the Inbox button's own count is drawn.
 */
function TabCount({
  tab,
  count,
}: {
  tab: InboxTab;
  count: number;
}): JSX.Element | null {
  if (count === 0) return null;
  return (
    <span
      className={cn(
        "min-w-[18px] rounded-full px-1.5 text-center text-[11px] font-semibold leading-[18px]",
        tab === "alerts"
          ? "bg-danger-text text-danger-surface text-danger-surface!"
          : "bg-background text-foreground"
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only">{tab === "alerts" ? " open" : " unread"}</span>
    </span>
  );
}

/** A tab's items, or why there are none to show. */
function InboxTabBody({
  tab,
  empty,
  onFollowLink,
}: {
  tab: InboxTab;
  empty: string;
  onFollowLink: () => void;
}): JSX.Element {
  const list = useNoticeList(tab, true);
  // Only with no rows to show: when a later refresh fails, the rows already
  // shown stay, and the next refresh brings them up to date.
  if (list.data === undefined) {
    return list.isError ? (
      <p role="alert" className="px-4 py-3 text-sm text-destructive">
        Your Inbox could not be loaded.
      </p>
    ) : (
      <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }
  if (list.data.items.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul aria-label={TABS.find(entry => entry.tab === tab)?.label}>
      {list.data.items.map(notice => (
        <li key={notice.id}>
          <InboxRow notice={notice} onFollowLink={onFollowLink} />
        </li>
      ))}
    </ul>
  );
}
