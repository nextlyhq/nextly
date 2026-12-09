"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Skeleton,
} from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { AlertTriangle, Info, Lock, RotateCcw } from "@admin/components/icons";

/** Placeholder rows while the first page is read. */
function LoadingRows(): JSX.Element {
  const widths = [62, 48, 70, 55, 66, 40];
  const lines = [34, 40, 28, 38, 30, 36];
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading activity"
      className="overflow-hidden rounded-lg border border-border bg-card"
    >
      {widths.map((width, index) => (
        <div
          key={width}
          className={`grid grid-cols-[28px_minmax(0,1fr)] items-center gap-3 px-3.5 py-3.5 lg:grid-cols-[44px_28px_minmax(0,1fr)] lg:px-5 ${
            index > 0 ? "border-t border-border" : ""
          }`}
        >
          <Skeleton className="hidden h-3 w-[34px] lg:block" />
          <Skeleton className="size-7 rounded-full" />
          <span className="grid gap-[7px]">
            <Skeleton className="h-3" style={{ width: `${width}%` }} />
            <Skeleton className="h-2.5" style={{ width: `${lines[index]}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** A quiet card in the list's place: empty, or not read far enough yet. */
function Quiet({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children?: ReactNode;
}): JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="grid justify-items-center gap-1.5 px-5 py-8 text-center text-sm">
        <p>{title}</p>
        <p className="max-w-[52ch] text-[13px] text-muted-foreground">
          {detail}
        </p>
      </div>
      {children}
    </div>
  );
}

/** A first page that failed: said in the list's place, with Try again. */
function Failed({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTriangle className="size-4" aria-hidden />
      <AlertTitle>The Activity log couldn’t be loaded.</AlertTitle>
      <AlertDescription>
        <p>Check your connection and try again. Nothing was changed.</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RotateCcw className="size-4" aria-hidden />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** What stands in the list's place. */
export type BodyState =
  | "loading"
  | "failed"
  /** Nothing yet, with more behind it: never called empty. */
  | "unchecked"
  | "empty"
  | "rows";

/** Which of the states the list is in. */
export function bodyStateOf(list: {
  isLoading: boolean;
  failedFirst: boolean;
  rows: number;
  hasNext: boolean;
}): BodyState {
  if (list.isLoading) return "loading";
  if (list.failedFirst) return "failed";
  if (list.rows > 0) return "rows";
  return list.hasNext ? "unchecked" : "empty";
}

export interface ActivityLogBodyProps {
  state: BodyState;
  filtered: boolean;
  /** Load more, or the end of the list. */
  footer: ReactNode;
  /** The list itself, drawn in the "rows" state. */
  list: ReactNode;
  onRetry: () => void;
  onClear: () => void;
}

/**
 * The list, or what stands in its place: placeholder rows, the error with
 * Try again, the rows not checked yet, a new site's empty state, or nothing
 * matching with Clear filters.
 */
export function ActivityLogBody({
  state,
  filtered,
  footer,
  list,
  onRetry,
  onClear,
}: ActivityLogBodyProps): JSX.Element {
  switch (state) {
    case "loading":
      return <LoadingRows />;
    case "failed":
      return <Failed onRetry={onRetry} />;
    case "unchecked":
      return (
        <Quiet
          title="Nothing you can see in the newest part of the log."
          detail="Older rows haven’t been checked yet."
        >
          {footer}
        </Quiet>
      );
    case "empty":
      return filtered ? (
        <Quiet
          title="Nothing matches these filters."
          detail="Try fewer filters or a longer date range."
        >
          <div className="-mt-6 flex justify-center pb-8">
            <Button variant="outline" size="sm" onClick={onClear}>
              Clear filters
            </Button>
          </div>
        </Quiet>
      ) : (
        <Quiet
          title="Nothing has happened on this site yet."
          detail="Changes to content, settings and people, sign-ins, agents’ work and system runs appear here as they happen."
        />
      );
    case "rows":
      return <>{list}</>;
  }
}

/** Load more, or the end of the list once a load found its last rows. */
export function LoadMoreFooter({
  hasNext,
  loadingMore,
  loadedMore,
  onLoadMore,
}: {
  hasNext: boolean;
  loadingMore: boolean;
  loadedMore: boolean;
  onLoadMore: () => void;
}): JSX.Element | null {
  if (hasNext) {
    return (
      <div className="flex justify-center border-t border-border p-3.5">
        {/* Kept focusable while it loads, so focus stays where it was. */}
        <Button
          variant="outline"
          data-load-more=""
          aria-disabled={loadingMore}
          onClick={onLoadMore}
        >
          {loadingMore ? "Loading…" : "Load more"}
        </Button>
      </div>
    );
  }
  if (!loadedMore) return null;
  // Focus lands here when the last load found nothing more.
  return (
    <p
      tabIndex={-1}
      data-list-end=""
      className="border-t border-border p-3.5 text-center text-[12.5px] text-muted-foreground focus:outline-none"
    >
      That’s everything kept for these filters.
    </p>
  );
}

/**
 * A status line, mounted from the first paint and kept: only its words
 * change, which is what a screen reader announces. Off, it holds nothing
 * and takes no room.
 */
function StatusLine({
  on,
  icon,
  children,
  onRetry,
  live = true,
}: {
  on: boolean;
  icon: "info" | "alert";
  children: ReactNode;
  onRetry?: () => void;
  /** False where the words are announced elsewhere, said afresh each time. */
  live?: boolean;
}): JSX.Element {
  const Icon = icon === "info" ? Info : AlertTriangle;
  return (
    <div
      className={
        on
          ? "flex items-start gap-2 text-[13px] text-muted-foreground"
          : "sr-only"
      }
    >
      {on && <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      {/* The words and Try again wrap as one text beside the icon, so on a
          phone neither the icon nor the link is left on a line of its own. */}
      <div className="min-w-0">
        <p role={live ? "status" : undefined} className="inline">
          {on ? children : null}
        </p>
        {on && onRetry && (
          <>
            {" "}
            <Button
              variant="link"
              size="sm"
              className="inline h-auto p-0 align-baseline text-[13px]"
              onClick={onRetry}
            >
              Try again
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export interface ListNotesProps {
  /** What a Load more found, said to a screen reader. */
  loaded: string;
  /** Why a filter from the address was left out. */
  notice: string | null;
  /** Rows may be missing: a check couldn't be answered. */
  incomplete: boolean;
  /** The last Load more failed. */
  loadMoreFailed: boolean;
  /** Reading the loaded rows again failed. */
  refreshFailed: boolean;
  /** The privacy line, drawn once there is a list to qualify. */
  privacy: boolean;
  onRetryLoadMore: () => void;
  onRetryRefresh: () => void;
}

/** The lines above the list: what was left out, what may be missing, what failed, and the privacy line. */
export function ListNotes({
  loaded,
  notice,
  incomplete,
  loadMoreFailed,
  refreshFailed,
  privacy,
  onRetryLoadMore,
  onRetryRefresh,
}: ListNotesProps): JSX.Element {
  return (
    <>
      <p role="status" className="sr-only">
        {loaded}
      </p>
      <StatusLine on={notice !== null} icon="info">
        {notice}
      </StatusLine>
      <StatusLine on={incomplete} icon="info" onRetry={onRetryRefresh}>
        Some rows may be missing, because a permission check couldn’t be
        answered just now.
      </StatusLine>
      {/* Load more says its own failure, so a second failure is heard too. */}
      <StatusLine
        on={loadMoreFailed}
        icon="alert"
        live={false}
        onRetry={onRetryLoadMore}
      >
        Couldn’t load more rows. What loaded before is still here.
      </StatusLine>
      <StatusLine on={refreshFailed} icon="alert" onRetry={onRetryRefresh}>
        Couldn’t refresh, so this shows what loaded before.
      </StatusLine>
      {privacy && (
        <p className="flex items-start gap-2 text-xs leading-[17px] text-muted-foreground">
          <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span>
            Rows keep the names of changed fields, not their values, content or
            secrets, except old → new for a role’s name and permissions, a few
            on/off switches and the site name. An entry’s own History holds its
            versions.
          </span>
        </p>
      )}
    </>
  );
}

/**
 * How many rows are shown, newest first, whether filtered, and in which
 * zone: a status message mounted from the first paint, its words changed
 * with each new view, so a change of filter is announced.
 */
export function CountLine({
  count,
  onClear,
}: {
  /** The count's words, or null while the list is read or failed. */
  count: string | null;
  /** Clear filters, offered here at width; on a phone it sits by the Filters button. */
  onClear: (() => void) | undefined;
}): JSX.Element {
  return (
    <div
      className={
        count === null
          ? "sr-only"
          : "flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground"
      }
    >
      <span role="status" data-testid="activity-count">
        {count}
      </span>
      {count !== null && onClear && (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-[13px]"
          onClick={onClear}
        >
          Clear filters
        </Button>
      )}
    </div>
  );
}
