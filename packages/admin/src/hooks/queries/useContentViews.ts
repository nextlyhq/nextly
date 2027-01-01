"use client";

/**
 * The Content panel's Views as the admin reads them: the panel's numbers
 * (how many drafts and scheduled changes the reader may open), and a page of
 * one View's rows for its page, each row named, linked and placed.
 *
 * @module hooks/queries/useContentViews
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  contentTypeKey,
  useContentTypeLabels,
} from "@admin/hooks/queries/useContentTypeLabels";
import {
  type PagedRows,
  usePageCursors,
} from "@admin/hooks/queries/usePageCursors";
import { useRouter } from "@admin/hooks/useRouter";
import { describeActivityActor } from "@admin/lib/dashboard";
import type { OpenedDocument } from "@admin/lib/navigation/document-address";
import {
  type OpenOptions,
  useDocumentAddress,
} from "@admin/lib/navigation/useDocumentAddress";
import {
  type ContentViewChanger,
  type ContentViewCounts,
  type ContentViewName,
  type ContentViewRow,
  fetchContentViewCounts,
  fetchContentViewPage,
} from "@admin/services/contentViewsApi";

/**
 * The query keys of the Views, under the dashboard's root: every write that
 * refreshes the dashboard (an entry saved, created or deleted, a Single
 * saved) refreshes the Views' numbers and pages with it.
 */
const contentViewKeys = {
  all: () => ["dashboard", "content-views"] as const,
  counts: () => ["dashboard", "content-views", "counts"] as const,
  page: (view: ContentViewName, limit: number, before: string | null) =>
    ["dashboard", "content-views", "page", view, limit, before] as const,
};

/** How long the panel's numbers stand before a move to another page reads them again. */
const COUNTS_FRESH_FOR = 30 * 1000;

/**
 * The panel's numbers. The panel draws its rows whatever this answers: the
 * numbers fill in when they arrive, and a read that failed draws no numbers
 * and offers to ask again. Every row of the Views observes this one read, so
 * a failure is not asked again as each one mounts (`retryOnMount: false`),
 * and is asked once more at most. Read again as the admin moves to another
 * page once they are older than half a minute, so a draft saved on the way
 * shows in the number.
 */
export function useContentViewCounts(): {
  data: ContentViewCounts | undefined;
  isPending: boolean;
  error: Error | null;
  retry: () => void;
} {
  const query = useQuery({
    queryKey: contentViewKeys.counts(),
    queryFn: fetchContentViewCounts,
    staleTime: COUNTS_FRESH_FOR,
    retry: 1,
    retryOnMount: false,
  });
  useCountsAgainOnNavigation();
  return {
    data: query.data,
    isPending: query.isPending && !query.isError,
    error: query.error ?? null,
    retry: () => void query.refetch(),
  };
}

/**
 * Read the panel's numbers again as the admin moves to another page, when
 * they are stale; not on the first draw, which the panel's own read answers,
 * and never while a failed read waits to be asked again by hand.
 */
function useCountsAgainOnNavigation(): void {
  const queryClient = useQueryClient();
  const { pathname } = useRouter();
  const shownAt = useRef(pathname);
  useEffect(() => {
    if (shownAt.current === pathname) return;
    shownAt.current = pathname;
    const key = contentViewKeys.counts();
    if (queryClient.getQueryState(key)?.status !== "success") return;
    void queryClient.refetchQueries({ queryKey: key, stale: true });
  }, [pathname, queryClient]);
}

/** One row of a View's page, as it is drawn. */
export interface ContentViewListRow {
  key: string;
  title: string;
  href: string;
  /** The collection or Single it lives in, with its language for a part in one. */
  where: string;
  at: string;
  /** Who edited or saved it last, where the trail names someone. */
  by?: string;
  action?: "publish" | "unpublish";
  /** The release that carries it; absent for a document scheduled alone. */
  release?: { id: string; title: string };
}

/** The actor's name by the admin's one rule for an activity actor; none where it gives none. */
function changerName(by: ContentViewChanger): string | undefined {
  const name = describeActivityActor({ ...by, userEmail: null }).name;
  return name === "" ? undefined : name;
}

/** The document a row names, as the admin's address rule takes it. */
function documentOf(row: ContentViewRow): OpenedDocument {
  return row.kind === "single"
    ? { kind: "single", slug: row.slug }
    : { kind: "collection", slug: row.slug, id: row.entryId };
}

/** The language a row's address opens, where the row names one. */
function languageOf(row: ContentViewRow): OpenOptions | undefined {
  return row.locale === null ? undefined : { locale: row.locale };
}

/** What a row adds where its View names it: who, the action, the release. */
function extrasOf(
  row: ContentViewRow
): Pick<ContentViewListRow, "by" | "action" | "release"> {
  const by = row.by ? changerName(row.by) : undefined;
  return {
    ...(by === undefined ? {} : { by }),
    ...(row.action === undefined ? {} : { action: row.action }),
    ...(row.release ? { release: row.release } : {}),
  };
}

/**
 * A page of one View's rows. Each page past the first is read from the cursor
 * the page before handed back (`nextBefore`), as the waiting view walks its
 * pages; the View counts no total, so the page says only whether there is a
 * next or an earlier one.
 */
export function useContentViewPage({
  view,
  page,
  limit,
}: {
  view: ContentViewName;
  page: number;
  limit: number;
}): PagedRows<ContentViewListRow> & {
  /** The server could not read part of this page: rows may be missing. */
  incomplete: boolean;
  /** Reads the page again. */
  retry: () => void;
} {
  // Where each page starts, as the page before handed it back.
  const { before, recordNext } = usePageCursors(page);
  const query = useQuery({
    queryKey: contentViewKeys.page(view, limit, before ?? null),
    queryFn: () =>
      fetchContentViewPage(
        before === undefined ? { view, limit } : { view, limit, before }
      ),
    // A page past the first is read only once its start is known.
    enabled: page === 1 || before !== undefined,
    // Read again each time the page is opened: a write the dashboard's root
    // does not hear of (a release scheduled or cancelled) still shows on the
    // next visit, never a copy kept from before it.
    staleTime: 0,
  });
  const nextBefore = query.data?.meta.nextBefore;
  // Recorded as the page arrives, so the Next it enables already knows where
  // the next page starts.
  recordNext(nextBefore);
  const labels = useContentTypeLabels();
  const addressOf = useDocumentAddress();
  const rowOf = (row: ContentViewRow): ContentViewListRow => {
    const label = labels.get(contentTypeKey(row.kind, row.slug)) ?? row.slug;
    return {
      // A scheduled row is one schedule of its document, which another
      // release may schedule too: its own id tells the two apart.
      key: `${row.kind}:${row.slug}:${row.entryId}:${row.locale ?? "-"}:${row.scheduleId ?? "-"}`,
      title: row.title,
      // The admin's one rule for a document's address, in the row's own
      // language where it names one.
      href: addressOf(documentOf(row), languageOf(row)),
      where: row.locale === null ? label : `${label} (${row.locale})`,
      at: row.at,
      ...extrasOf(row),
    };
  };
  return {
    rows: (query.data?.items ?? []).map(rowOf),
    hasNext: nextBefore !== undefined,
    hasPrev: page > 1,
    isLoading: query.isLoading,
    error: query.error ?? null,
    incomplete: query.data?.meta.incomplete === true,
    retry: () => void query.refetch(),
  };
}
