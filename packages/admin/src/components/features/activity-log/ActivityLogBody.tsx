"use client";

import { Button, Skeleton } from "@nextlyhq/ui";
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
    <div className="rounded-lg border border-border bg-card">
      <div
        role="alert"
        className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 gap-y-1 p-5 text-sm"
      >
        <AlertTriangle className="mt-0.5 size-4 text-danger-text" aria-hidden />
        <p>The Activity log couldn’t be loaded.</p>
        <p className="col-start-2 text-[13px] text-muted-foreground">
          Check your connection and try again. Nothing was changed.
        </p>
        <div className="col-start-2 mt-2">
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCcw className="size-4" aria-hidden />
            Try again
          </Button>
        </div>
      </div>
    </div>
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
          aria-disabled={loadingMore}
          onClick={onLoadMore}
        >
          {loadingMore ? "Loading…" : "Load more"}
        </Button>
      </div>
    );
  }
  if (!loadedMore) return null;
  return (
    <p className="border-t border-border p-3.5 text-center text-[12.5px] text-muted-foreground">
      That’s everything kept for these filters.
    </p>
  );
}

/** A quiet line above the list, said as a status message. */
function Note({
  icon,
  children,
  onRetry,
}: {
  icon: "info" | "alert";
  children: ReactNode;
  onRetry?: () => void;
}): JSX.Element {
  const Icon = icon === "info" ? Info : AlertTriangle;
  return (
    <p
      role="status"
      className="flex flex-wrap items-start gap-x-2 gap-y-1 text-[13px] text-muted-foreground"
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
      {onRetry && (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-[13px]"
          onClick={onRetry}
        >
          Try again
        </Button>
      )}
    </p>
  );
}

export interface ListNotesProps {
  /** How many rows a Load more found, said to a screen reader. */
  loaded: string;
  /** Why a filter from the address was left out. */
  notice: string | null;
  /** Rows may be missing: a check couldn't be answered. */
  incomplete: boolean;
  /** A later page failed, and what loaded before is kept. */
  laterFailed: boolean;
  /** The privacy line, drawn once there is a list to qualify. */
  privacy: boolean;
  onRetry: () => void;
}

/** The lines above the list: what was left out, what may be missing, and the privacy line. */
export function ListNotes({
  loaded,
  notice,
  incomplete,
  laterFailed,
  privacy,
  onRetry,
}: ListNotesProps): JSX.Element {
  return (
    <>
      <p role="status" className="sr-only">
        {loaded}
      </p>
      {notice && <Note icon="info">{notice}</Note>}
      {incomplete && (
        <Note icon="info" onRetry={onRetry}>
          Some rows may be missing, because a permission check couldn’t be
          answered just now.
        </Note>
      )}
      {laterFailed && (
        <Note icon="alert" onRetry={onRetry}>
          Couldn’t load more, so this shows what loaded before.
        </Note>
      )}
      {privacy && (
        <p className="flex items-start gap-2 text-xs leading-[17px] text-muted-foreground">
          <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span>
            Rows keep the names of changed fields, never their values, content
            or secrets. An entry’s own History holds its versions.
          </span>
        </p>
      )}
    </>
  );
}

/** How many rows are shown, newest first, whether filtered, and in which zone. */
export function CountLine({
  shown,
  filtered,
  zone,
  onClear,
}: {
  shown: string;
  filtered: boolean;
  zone: string;
  /** Clear filters, offered here at width; on a phone it sits by the Filters button. */
  onClear: (() => void) | undefined;
}): JSX.Element {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground"
    >
      <span>
        {shown} shown, newest first
        {filtered ? " · filtered" : ""} · times in {zone}
      </span>
      {onClear && (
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
