"use client";

/**
 * One Inbox item: its text, how long ago it happened and the area it came
 * from, marked when unread by a dot and a heavier weight, and named "Unread"
 * to screen readers, so the mark never rests on color alone.
 *
 * Opening it (a click, or Enter) marks it read and follows its link; an item
 * with no link is marked read where it is. Being shown never marks it read.
 * A read item's menu offers "Mark as unread".
 *
 * An alert still open says so: "since 09:12 · stays until fixed", from when the
 * problem was first reported, since reading it does not end it. A critical
 * one is drawn on the danger status's surface. A row standing for a group of
 * items says "grouped", with the newest one's time; opening it reads them all.
 *
 * @module components/features/notifications/InboxRow
 */
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { MoreHorizontal } from "lucide-react";
import type { JSX, ReactNode } from "react";
import { useRef } from "react";

import { Link } from "@admin/components/ui/link";
import { formatDateWithAdminTimezone } from "@admin/hooks/useAdminDateFormatter";
import { formatRelativeTime } from "@admin/lib/dashboard";
import { cn } from "@admin/lib/utils";

import { AlertActions } from "./AlertActions";
import { noticeSource } from "./notice-source";
import type { Notice } from "./notices-api";
import { useMarkNoticesRead, useMarkNoticesUnread } from "./useNotices";

/** The row's opening control: the whole row, focusable, one tab stop. */
const OPEN_CLASS =
  "flex min-w-0 flex-1 gap-3 px-4 py-3 text-left hover-subtle-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary";

export function InboxRow({
  notice,
  onFollowLink,
}: {
  notice: Notice;
  /** Called as the item's link is followed, so the Inbox can close. */
  onFollowLink: () => void;
}): JSX.Element {
  const unread = notice.readAt === null;
  const open = isOpenAlert(notice);
  const markRead = useMarkNoticesRead();
  const markUnread = useMarkNoticesUnread();
  const link = notice.subject.gone ? null : notice.subject.link;
  const rowRef = useRef<HTMLDivElement>(null);
  // Set as "Mark as unread" is chosen. The menu would hand focus back to its
  // own button, which goes once the row is unread, so focus would fall to the
  // page; it goes to the row's opening control instead, which stays.
  const focusRowOnClose = useRef(false);

  // Opening is the one act that reads an item; an item already read is left
  // with the time it was first read.
  const markOpened = (): void => {
    if (unread) {
      markRead.mutate({
        ids: [notice.id],
        ...(isOpenAlert(notice) ? { open: true } : {}),
      });
    }
  };

  const content = <InboxRowContent notice={notice} unread={unread} />;

  return (
    <div
      ref={rowRef}
      data-testid={open ? "inbox-open-alert" : undefined}
      className={cn(
        "group flex items-start border-b border-border last:border-b-0",
        open && notice.critical && "bg-danger-surface"
      )}
    >
      {/* The opening control, and below it, outside it, what an open
          alert offers to fix its problem. */}
      <div className="flex min-w-0 flex-1 flex-col">
        {link ? (
          <Link
            href={link}
            data-inbox-open=""
            className={OPEN_CLASS}
            onClick={() => {
              markOpened();
              onFollowLink();
            }}
            // A middle click opens the item in a new browser tab: it is
            // opened, so it is read, though this Inbox stays open.
            onAuxClick={event => {
              if (event.button === 1) markOpened();
            }}
          >
            {content}
          </Link>
        ) : (
          <button
            type="button"
            data-inbox-open=""
            className={OPEN_CLASS}
            onClick={markOpened}
          >
            {content}
          </button>
        )}
        {open ? (
          <AlertActions
            notice={notice}
            className="pb-3 pl-9 pr-4"
            onOpened={markOpened}
            onFollowLink={onFollowLink}
          />
        ) : null}
      </div>
      {unread ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`More actions for ${notice.title}`}
              className="mr-2 mt-2.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover-subtle-row hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          {/* Above the Inbox popover it opens from: a menu sits at z-50 and a
              popover at z-[100], so without this it would open underneath
              the rows it belongs to and could not be clicked. */}
          <DropdownMenuContent
            align="end"
            className="z-[110]"
            onCloseAutoFocus={event => {
              if (!focusRowOnClose.current) return;
              focusRowOnClose.current = false;
              event.preventDefault();
              rowRef.current
                ?.querySelector<HTMLElement>("[data-inbox-open]")
                ?.focus();
            }}
          >
            <DropdownMenuItem
              onSelect={() => {
                focusRowOnClose.current = true;
                markUnread.mutate({ ids: [notice.id] });
              }}
            >
              Mark as unread
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** What a row says: the unread mark, the item's text, and when and where from. */
export function InboxRowContent({
  notice,
  unread,
}: {
  notice: Notice;
  unread: boolean;
}): ReactNode {
  const source = noticeSource(notice.kind);
  return (
    <>
      {/* The dot is a shape, present or absent, not a color change; the
          heavier title and the spoken "Unread" carry the same mark. */}
      <span
        aria-hidden="true"
        data-testid={unread ? "inbox-unread-dot" : undefined}
        className={cn(
          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
          !unread
            ? "bg-transparent"
            : isOpenAlert(notice) && notice.critical
              ? "bg-danger-solid"
              : "bg-primary"
        )}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span
          className={cn(
            "text-sm text-foreground",
            unread ? "font-semibold" : "font-normal"
          )}
        >
          {unread ? <span className="sr-only">Unread: </span> : null}
          {notice.title}
        </span>
        {notice.body ? (
          <span className="text-xs text-muted-foreground">{notice.body}</span>
        ) : null}
        <span className="text-xs text-muted-foreground">
          {whenLine(notice).join(" · ")}
          {source ? ` · ${source}` : null}
        </span>
      </span>
    </>
  );
}

/** An alert whose problem is not over yet. */
export function isOpenAlert(notice: Notice): boolean {
  return notice.intent === "operational" && notice.resolvedAt === null;
}

/**
 * Whether an item may be marked Done: anything in For you, and an alert once
 * it is fixed. An open alert stays until its problem is over.
 */
export function canBeDone(notice: Notice): boolean {
  return notice.doneAt === null && !isOpenAlert(notice);
}

/**
 * What a row says of when: how long ago it was last written, or for an open
 * alert standing alone, since when the problem has lasted; then "grouped" for
 * a row standing for several items, "stays until fixed" for an open alert,
 * read or not, and "Fixed" with when for an alert whose problem is over, as
 * the Inbox page keeps it.
 */
function whenLine(notice: Notice): string[] {
  const grouped = notice.group !== null && notice.group.count > 1;
  const open = isOpenAlert(notice);
  const parts = [
    open && !grouped
      ? `since ${sinceTime(notice.createdAt)}`
      : formatRelativeTime(notice.updatedAt),
  ];
  if (grouped) parts.push("grouped");
  if (open) parts.push("stays until fixed");
  if (notice.intent === "operational" && notice.resolvedAt !== null) {
    parts.push(`Fixed ${formatRelativeTime(notice.resolvedAt)}`);
  }
  return parts;
}

/**
 * When an open problem began, as a person reads it at a glance: the time of
 * day when it began today ("09:12"), the date otherwise ("28 Nov"). In the
 * admin's time zone, as every other date in the admin is, so the day and the
 * time agree with them.
 */
function sinceTime(iso: string): string {
  const day = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  const today =
    formatDateWithAdminTimezone(iso, day) ===
    formatDateWithAdminTimezone(new Date(), day);
  return today
    ? formatDateWithAdminTimezone(iso, { hour: "2-digit", minute: "2-digit" })
    : formatDateWithAdminTimezone(iso, { day: "numeric", month: "short" });
}
