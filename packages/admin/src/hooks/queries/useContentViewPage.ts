"use client";

/**
 * A page of one Content View's rows as the admin draws it, each row named,
 * linked and placed. Only the Views' pages import it, so the panel every
 * screen draws never loads it; the panel's numbers are `useContentViews`.
 *
 * @module hooks/queries/useContentViewPage
 */
import { useQuery } from "@tanstack/react-query";

import {
  contentTypeKey,
  useContentTypeLabels,
} from "@admin/hooks/queries/useContentTypeLabels";
import { contentViewKeys } from "@admin/hooks/queries/useContentViews";
import {
  type PagedRows,
  usePageCursors,
} from "@admin/hooks/queries/usePageCursors";
import { describeActivityActor } from "@admin/lib/dashboard";
import type { OpenedDocument } from "@admin/lib/navigation/document-address";
import {
  type OpenOptions,
  useDocumentAddress,
} from "@admin/lib/navigation/useDocumentAddress";
import {
  type ContentViewChanger,
  type ContentViewName,
  type ContentViewRow,
  fetchContentViewPage,
} from "@admin/services/contentViewsApi";

/** One row of a View's page, as it is drawn. */
export interface ContentViewListRow {
  key: string;
  title: string;
  href: string;
  /** The collection or Single it lives in, with its language for a part in one. */
  where: string;
  at: string;
  /** Who changed it last, where the trail names someone. */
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
