"use client";

/**
 * One row of the Inbox page: a box to choose it, the item as the popover
 * draws it, and a menu of what may be done to it.
 *
 * Opening it (a click, or Enter) marks it read and follows its link. An item
 * with no link opens in place: its whole text below it, marked read, as an
 * item is read by being opened. A row standing for a group opens to the items
 * it holds, each openable on its own; marking the row read or Done marks each
 * of them.
 *
 * The menu offers "Mark as read" or "Mark as unread", and "Done" for an item
 * that may be Done (anything in For you, and a fixed alert), or "Move back to
 * Inbox" in Done. An open alert's menu says it can be Done once fixed.
 *
 * @module components/features/notifications/InboxPageRow
 */
import {
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { ChevronDown, ChevronRight, MoreHorizontal } from "lucide-react";
import type { JSX } from "react";
import { useId, useState } from "react";

import { Link } from "@admin/components/ui/link";
import { cn } from "@admin/lib/utils";

import { canBeDone, InboxRowContent, isOpenAlert } from "./InboxRow";
import { noticeSource } from "./notice-source";
import type { InboxView, Notice } from "./notices-api";
import {
  useInboxGroupMembers,
  useMarkNoticesDone,
  useMarkNoticesRead,
  useMarkNoticesUndone,
  useMarkNoticesUnread,
} from "./useNotices";

/** The row's opening control: the item's text, focusable, one tab stop. */
const OPEN_CLASS =
  "flex min-w-0 flex-1 gap-3 py-3 pr-2 text-left hover-subtle-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary";

export function InboxPageRow({
  notice,
  view,
  selected,
  onSelect,
}: {
  notice: Notice;
  view: InboxView;
  selected: boolean;
  onSelect: (on: boolean) => void;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const markRead = useMarkNoticesRead();
  const unread = notice.readAt === null;
  const grouped = notice.group !== null && notice.group.count > 1;
  const link = notice.subject.gone ? null : notice.subject.link;
  const open = isOpenAlert(notice);

  // Opening is the one act that reads an item; one already read keeps the
  // time it was first read.
  const markOpened = (): void => {
    if (unread) markRead.mutate({ ids: [notice.id] });
  };

  const content = <InboxRowContent notice={notice} unread={unread} />;

  return (
    <div
      className={cn(
        "border-b border-border last:border-b-0",
        open && notice.critical && "bg-danger-surface"
      )}
    >
      <div className="flex items-start gap-1 pl-3">
        <div className="flex h-11 shrink-0 items-center pr-1">
          <Checkbox
            checked={selected}
            onCheckedChange={checked => onSelect(checked === true)}
            aria-label={`Select ${notice.title}`}
          />
        </div>
        {grouped ? (
          // A collapsed row opens to the items it holds; opening the list
          // marks none of them read, each is read as it is opened.
          <button
            type="button"
            data-inbox-open=""
            aria-expanded={expanded}
            aria-controls={detailId}
            className={OPEN_CLASS}
            onClick={() => setExpanded(value => !value)}
          >
            {content}
            {expanded ? (
              <ChevronDown
                aria-hidden="true"
                className="ml-auto mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
              />
            ) : (
              <ChevronRight
                aria-hidden="true"
                className="ml-auto mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
              />
            )}
          </button>
        ) : link ? (
          <Link
            href={link}
            data-inbox-open=""
            className={OPEN_CLASS}
            onClick={markOpened}
            // A middle click opens it in a new browser tab: it is opened, so
            // it is read, though this page stays.
            onAuxClick={event => {
              if (event.button === 1) markOpened();
            }}
          >
            {content}
          </Link>
        ) : (
          // No link: it opens in place, below, and is read as it opens.
          <button
            type="button"
            data-inbox-open=""
            aria-expanded={expanded}
            aria-controls={detailId}
            className={OPEN_CLASS}
            onClick={() => {
              if (!expanded) markOpened();
              setExpanded(value => !value);
            }}
          >
            {content}
          </button>
        )}
        <RowMenu notice={notice} view={view} />
      </div>
      {expanded ? (
        <div id={detailId} className="pb-3 pl-12 pr-4">
          {grouped ? (
            <GroupMembers notice={notice} view={view} />
          ) : (
            <OpenedInPlace notice={notice} />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** An item with no link, opened in place: all it says, and where from. */
function OpenedInPlace({ notice }: { notice: Notice }): JSX.Element {
  const source = noticeSource(notice.kind);
  return (
    <div
      data-testid="inbox-opened-in-place"
      className="rounded-md border border-border bg-background px-3 py-2 text-sm"
    >
      <p className="text-foreground">{notice.title}</p>
      {notice.body ? (
        <p className="mt-1 text-muted-foreground">{notice.body}</p>
      ) : null}
      {source ? (
        <p className="mt-1 text-xs text-muted-foreground">From {source}</p>
      ) : null}
    </div>
  );
}

/** The items a collapsed row holds, each one openable on its own. */
function GroupMembers({
  notice,
  view,
}: {
  notice: Notice;
  view: InboxView;
}): JSX.Element {
  const markRead = useMarkNoticesRead();
  const members = useInboxGroupMembers(
    { view, kind: notice.kind, group: notice.group?.key ?? "" },
    notice.group !== null
  );
  if (members.data === undefined) {
    return members.isError ? (
      <p role="alert" className="text-sm text-destructive">
        These items could not be loaded.
      </p>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }
  return (
    <ul
      aria-label={`Items in ${notice.title}`}
      className="rounded-md border border-border bg-background"
    >
      {members.data.items.map(member => {
        const unread = member.readAt === null;
        const link = member.subject.gone ? null : member.subject.link;
        const opened = (): void => {
          if (unread) markRead.mutate({ ids: [member.id] });
        };
        const content = <InboxRowContent notice={member} unread={unread} />;
        return (
          <li
            key={member.id}
            className="border-b border-border px-3 last:border-b-0"
          >
            {link ? (
              <Link href={link} className={OPEN_CLASS} onClick={opened}>
                {content}
              </Link>
            ) : (
              <button type="button" className={OPEN_CLASS} onClick={opened}>
                {content}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A row's own actions, for it alone (a collapsed row's, for its group). */
function RowMenu({
  notice,
  view,
}: {
  notice: Notice;
  view: InboxView;
}): JSX.Element {
  const markRead = useMarkNoticesRead();
  const markUnread = useMarkNoticesUnread();
  const markDone = useMarkNoticesDone();
  const markUndone = useMarkNoticesUndone();
  const ids = [notice.id];
  return (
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
      <DropdownMenuContent align="end">
        {notice.readAt === null ? (
          <DropdownMenuItem onSelect={() => markRead.mutate({ ids })}>
            Mark as read
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => markUnread.mutate({ ids })}>
            Mark as unread
          </DropdownMenuItem>
        )}
        {view === "done" ? (
          <DropdownMenuItem onSelect={() => markUndone.mutate({ ids })}>
            Move back to Inbox
          </DropdownMenuItem>
        ) : canBeDone(notice) ? (
          <DropdownMenuItem onSelect={() => markDone.mutate({ ids })}>
            Done
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled>Done once it is fixed</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
