"use client";

/**
 * The Inbox page's list: three views, "For you", "Alerts" and "Done", each
 * paged newest first (Alerts' open alerts ahead of fixed ones), with the
 * kind filter, "Unread only", selection with a bar of actions for what is
 * selected, and each row's own menu.
 *
 * What the server holds is the only state that counts: every mark goes to
 * it, and every view is read again afterwards. Showing the page marks
 * nothing read; opening an item does. A collapsed row opens to the items it
 * holds, and marking it marks each of them.
 *
 * Selection is kept across pages, so items chosen on one page are still
 * chosen on the next, and cleared when the view or a filter changes, since
 * the items it held may no longer be listed.
 *
 * @module components/features/notifications/InboxPage
 */
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@nextlyhq/ui";
import { Content, List, Root, Trigger } from "@radix-ui/react-tabs";
import type { JSX } from "react";
import { useEffect, useId, useState } from "react";

import { Pagination } from "@admin/components/shared/pagination";
import { Link } from "@admin/components/ui/link";
import { PAGINATION } from "@admin/constants/pagination";
import { cn } from "@admin/lib/utils";

import { InboxPageRow } from "./InboxPageRow";
import { canBeDone } from "./InboxRow";
import type {
  InboxCounts,
  InboxPageResponse,
  InboxView,
  Notice,
  ReceivableKind,
} from "./notices-api";
import { NOTIFICATION_SETTINGS_HREF } from "./settings/notification-settings-href";
import { MAX_CHOSEN, useInboxSelection } from "./useInboxSelection";
import {
  tabCount,
  useInboxPage,
  useMarkNoticesDone,
  useMarkNoticesRead,
  useMarkNoticesUndone,
  useMarkNoticesUnread,
  useReceivableKinds,
  useUnreadNoticeCounts,
} from "./useNotices";

/** Each view's name, and what it says while it holds nothing. */
const VIEWS: ReadonlyArray<{ view: InboxView; label: string; empty: string }> =
  [
    { view: "for-you", label: "For you", empty: "Nothing for you right now." },
    {
      view: "alerts",
      label: "Alerts",
      empty: "No alerts. Everything on the site is working.",
    },
    {
      view: "done",
      label: "Done",
      empty: "Nothing is marked Done. Items you mark Done are kept here.",
    },
  ];

/** The kind filter's value for "every kind". */
const EVERY_KIND = "__every-kind__";

/** The page's rules, in the one line the page states them. */
export const INBOX_RULES = "Read when you open an item · Kept 90 days";

function isInboxView(value: string): value is InboxView {
  return VIEWS.some(entry => entry.view === value);
}

/**
 * The kinds a view's filter offers: those listed in its tab, or every kind
 * for Done, which holds items of both tabs.
 */
function kindsForView(
  kinds: readonly ReceivableKind[],
  view: InboxView
): ReceivableKind[] {
  return view === "done" ? [...kinds] : kinds.filter(kind => kind.tab === view);
}

export function InboxPage(): JSX.Element {
  const [view, setView] = useState<InboxView>("for-you");
  const [kind, setKind] = useState<string | undefined>(undefined);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(
    PAGINATION.TABLE_DEFAULT_PAGE_SIZE
  );

  const counts = useUnreadNoticeCounts();
  const kinds = useReceivableKinds();
  const list = useInboxPage({
    view,
    ...(kind === undefined ? {} : { kind }),
    ...(unreadOnly ? { unread: true } : {}),
    page,
    limit: pageSize,
  });

  // The items chosen, kept across pages and refreshed from each answer.
  const selection = useInboxSelection(list.data?.items);

  /** A new question: back to its first page, with nothing chosen. */
  const restart = (): void => {
    setPage(1);
    selection.clear();
  };

  const rows = list.data?.items ?? [];
  const steppedBack = pageAfterEmptied(list, page);
  // After the render that found the page emptied: a step is always to an
  // earlier page, so it happens once and settles.
  useEffect(() => {
    if (steppedBack !== null) setPage(steppedBack);
  }, [steppedBack]);
  const filtered = kind !== undefined || unreadOnly;

  return (
    <div className="flex flex-col gap-4">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span>{INBOX_RULES}</span>
        {/* Underlined in the text's own colour, as the admin's links are:
            a site's primary colour need not read at AA as small text. */}
        <Link
          href={NOTIFICATION_SETTINGS_HREF}
          className="rounded-sm font-medium text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Notification settings
        </Link>
      </p>
      <Root
        value={view}
        onValueChange={value => {
          if (!isInboxView(value)) return;
          setView(value);
          // Each view offers its own kinds, so a kind chosen in another
          // would leave this one empty for no reason the person can see.
          setKind(undefined);
          restart();
        }}
        className="flex flex-col gap-4"
      >
        <ViewTabs counts={counts.data} />

        <InboxFilters
          kinds={kindsForView(kinds.data ?? [], view)}
          kind={kind}
          unreadOnly={unreadOnly}
          onKindChange={next => {
            setKind(next);
            restart();
          }}
          onUnreadOnlyChange={next => {
            setUnreadOnly(next);
            restart();
          }}
        />

        <SelectionBar
          view={view}
          selected={selection.chosen}
          full={selection.full}
          onDone={selection.clear}
        />

        {VIEWS.map(({ view: each, label, empty }) => (
          <Content
            key={each}
            value={each}
            className="focus-visible:outline-none"
          >
            {each !== view ? null : (
              <ViewBody
                view={view}
                unreadOnly={unreadOnly}
                label={label}
                empty={filtered ? FILTERED_EMPTY : empty}
                rows={list.data === undefined ? undefined : rows}
                failed={list.isError}
                selected={selection.chosen}
                full={selection.full}
                onSelect={selection.choose}
              />
            )}
          </Content>
        ))}
      </Root>

      <InboxPagination
        answer={list.data}
        loading={list.isFetching}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={size => {
          setPageSize(size);
          // A new page size starts again from the first page; what was
          // chosen stays chosen, as on any other page change.
          setPage(1);
        }}
      />
    </div>
  );
}

/** The views' tabs, For you and Alerts with their counts, then Done. */
function ViewTabs({
  counts,
}: {
  counts: InboxCounts | undefined;
}): JSX.Element {
  return (
    <List
      aria-label="Inbox views"
      className="flex flex-wrap gap-1 border-b border-border pb-2"
    >
      {VIEWS.map(({ view, label }) => (
        <Trigger
          key={view}
          value={view}
          className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=active]:bg-muted data-[state=active]:text-foreground"
        >
          {label}
          {view === "done" ? null : (
            <ViewCount view={view} count={tabCount(counts, view)} />
          )}
        </Trigger>
      ))}
    </List>
  );
}

/** The pages of a view, shown once it has items; `page` counts from 1. */
function InboxPagination({
  answer,
  loading,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  answer: InboxPageResponse | undefined;
  loading: boolean;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}): JSX.Element | null {
  if (answer === undefined || answer.meta.total === 0) return null;
  return (
    <Pagination
      currentPage={page - 1}
      totalPages={Math.max(1, answer.meta.totalPages)}
      pageSize={pageSize}
      pageSizeOptions={PAGINATION.TABLE_PAGE_SIZE_OPTIONS}
      showPageSizeSelector
      totalItems={answer.meta.total}
      pageItemCount={answer.items.length}
      itemLabel="items"
      ariaLabel="Inbox pages"
      isLoading={loading}
      onPageChange={next => onPageChange(next + 1)}
      onPageSizeChange={onPageSizeChange}
    />
  );
}

/** What a view says when its filters leave nothing in it. */
const FILTERED_EMPTY = "Nothing matches these filters.";

/**
 * The page a list should show instead of `page`, or `null` to stay: a page
 * emptied by a mark (its last items marked Done, say) steps back to the last
 * page that still has items, rather than saying the view is empty.
 */
export function pageAfterEmptied(
  list: { data?: InboxPageResponse; isPlaceholderData: boolean },
  page: number
): number | null {
  const data = list.data;
  if (data === undefined || list.isPlaceholderData || page <= 1) return null;
  if (data.items.length > 0 || data.meta.total === 0) return null;
  // Only ever back, to a page that exists: a page and its count read a
  // moment apart can answer an empty page that still counts as in range.
  const last = Math.max(1, data.meta.totalPages);
  return last < page ? last : null;
}

/** The kind filter and "Unread only", each starting the view again. */
function InboxFilters({
  kinds,
  kind,
  unreadOnly,
  onKindChange,
  onUnreadOnlyChange,
}: {
  kinds: readonly ReceivableKind[];
  kind: string | undefined;
  unreadOnly: boolean;
  onKindChange: (kind: string | undefined) => void;
  onUnreadOnlyChange: (on: boolean) => void;
}): JSX.Element {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="flex items-center gap-2">
        <Label htmlFor={`${id}-kind`}>Kind</Label>
        <Select
          value={kind ?? EVERY_KIND}
          onValueChange={value =>
            onKindChange(value === EVERY_KIND ? undefined : value)
          }
        >
          <SelectTrigger id={`${id}-kind`} className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={EVERY_KIND}>All kinds</SelectItem>
            {kinds.map(each => (
              <SelectItem key={each.key} value={each.key}>
                {each.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <Switch
          id={`${id}-unread`}
          checked={unreadOnly}
          onCheckedChange={onUnreadOnlyChange}
        />
        <Label htmlFor={`${id}-unread`}>Unread only</Label>
      </div>
    </div>
  );
}

/** A view's rows, or why there are none to show. */
function ViewBody({
  view,
  unreadOnly,
  label,
  empty,
  rows,
  failed,
  selected,
  full,
  onSelect,
}: {
  view: InboxView;
  unreadOnly: boolean;
  label: string;
  empty: string;
  /** `undefined` until the first answer is in. */
  rows: Notice[] | undefined;
  failed: boolean;
  selected: ReadonlyMap<string, Notice>;
  /** No more may be chosen: rows not chosen cannot be. */
  full: boolean;
  onSelect: (notice: Notice, on: boolean) => void;
}): JSX.Element {
  if (rows === undefined) {
    return failed ? (
      <p role="alert" className="py-3 text-sm text-destructive">
        Your Inbox could not be loaded.
      </p>
    ) : (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }
  if (rows.length === 0) {
    return <p className="py-6 text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul aria-label={label} className="rounded-lg border border-border">
      {rows.map(notice => (
        <li key={notice.id}>
          <InboxPageRow
            notice={notice}
            view={view}
            unreadOnly={unreadOnly}
            selected={selected.has(notice.id)}
            selectable={!full || selected.has(notice.id)}
            onSelect={on => onSelect(notice, on)}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * A view's count beside its name and part of it: For you its unread items,
 * Alerts its alerts still open, as the popover's tabs count them.
 */
function ViewCount({
  view,
  count,
}: {
  view: InboxView;
  count: number;
}): JSX.Element | null {
  if (count === 0) return null;
  return (
    <span
      className={cn(
        "min-w-[18px] rounded-full px-1.5 text-center text-[11px] font-semibold leading-[18px]",
        view === "alerts"
          ? "bg-danger-text text-danger-surface text-danger-surface!"
          : "bg-background text-foreground"
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only">{view === "alerts" ? " open" : " unread"}</span>
    </span>
  );
}

/**
 * The bar for what is chosen: how many, and what may be done to them all at
 * once in the view shown. Clearing the choice is always offered.
 */
function SelectionBar({
  view,
  selected,
  full,
  onDone,
}: {
  view: InboxView;
  selected: ReadonlyMap<string, Notice>;
  /** As many are chosen as one mark may name. */
  full: boolean;
  /** Called once an action on the chosen items has finished. */
  onDone: () => void;
}): JSX.Element | null {
  if (selected.size === 0) return null;
  return (
    <div
      role="region"
      aria-label="Selected items"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2"
    >
      <span className="mr-2 text-sm font-medium" aria-live="polite">
        {selected.size} selected
        {full ? ` (the most at once: ${MAX_CHOSEN})` : null}
      </span>
      {/* Read and unread belong to the Inbox's views: a Done item is filed
          away, and is read or unread again once it is moved back. */}
      {view === "done" ? (
        <DoneViewMarks selected={selected} onDone={onDone} />
      ) : (
        <InboxViewMarks selected={selected} onDone={onDone} />
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onDone}>
        Clear selection
      </Button>
    </div>
  );
}

/**
 * The marks for items chosen in For you or Alerts: read, unread and Done.
 * Done is offered only when every chosen item may be Done; an open alert
 * among them says why it is not.
 */
function InboxViewMarks({
  selected,
  onDone,
}: {
  selected: ReadonlyMap<string, Notice>;
  onDone: () => void;
}): JSX.Element {
  const markRead = useMarkNoticesRead();
  const markUnread = useMarkNoticesUnread();
  const markDone = useMarkNoticesDone();
  const ids = [...selected.keys()];
  const busy = markRead.isPending || markUnread.isPending || markDone.isPending;
  const settle = { onSettled: onDone };
  const openAlertChosen = [...selected.values()].some(
    notice => !canBeDone(notice)
  );
  const refused = busy || openAlertChosen;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => markRead.mutate({ ids }, settle)}
      >
        Mark read
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => markUnread.mutate({ ids }, settle)}
      >
        Mark unread
      </Button>
      <Button
        type="button"
        size="sm"
        // Unavailable rather than disabled, so the reason beside it is
        // reached from it and focus is never lost.
        aria-disabled={refused}
        aria-describedby={openAlertChosen ? "inbox-done-refused" : undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={() => {
          if (!refused) markDone.mutate({ ids }, settle);
        }}
      >
        Done
      </Button>
      {openAlertChosen ? (
        <span id="inbox-done-refused" className="text-xs text-muted-foreground">
          An open alert can be marked Done once it is fixed.
        </span>
      ) : null}
    </>
  );
}

/** The mark for items chosen in Done: back to their tab. */
function DoneViewMarks({
  selected,
  onDone,
}: {
  selected: ReadonlyMap<string, Notice>;
  onDone: () => void;
}): JSX.Element {
  const markUndone = useMarkNoticesUndone();
  return (
    <Button
      type="button"
      size="sm"
      disabled={markUndone.isPending}
      onClick={() =>
        markUndone.mutate({ ids: [...selected.keys()] }, { onSettled: onDone })
      }
    >
      Move back to Inbox
    </Button>
  );
}
