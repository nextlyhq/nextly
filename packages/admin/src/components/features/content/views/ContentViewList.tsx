/**
 * One of the Content panel's Views as a page: its rows across every
 * collection and Single the reader may read, each naming its document (a link
 * to it), where it lives and when, and what the View adds: who changed it last
 * (Drafts), who saved it (Recently edited), or what a scheduled release will
 * do to it, and which release carries it (Scheduled). The pages are walked
 * one at a time, as the waiting view walks its own.
 *
 * @module components/features/content/views/ContentViewList
 */
import { Button, PageHeader, TableCell, TableRow } from "@nextlyhq/ui";
import { useState, type JSX } from "react";

import {
  DocumentCells,
  DocumentListLoading,
  DocumentTable,
  ListPager,
} from "@admin/components/features/content/list/DocumentListParts";
import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import {
  type ContentViewListRow,
  useContentViewPage,
} from "@admin/hooks/queries/useContentViewPage";
import { useAdminDateFormatter } from "@admin/hooks/useAdminDateFormatter";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import type { ContentViewName } from "@admin/services/contentViewsApi";

/** Rows on one page of a View. */
const PAGE_SIZE = 25;

/** What each View's page says and draws. */
interface ViewWords {
  title: string;
  description: string;
  /** The heading of the time column. */
  when: string;
  /** The heading of the person column, for a View that names one. */
  who?: string;
  empty: string;
  failed: string;
}

const WORDS: Record<ContentViewName, ViewWords> = {
  recent: {
    title: "Recently edited",
    description:
      "The latest save of each document, by anyone, across collections and Singles.",
    when: "Saved",
    who: "Saved by",
    empty: "Nothing you can open has been saved yet.",
    failed: "What was edited recently couldn't be read.",
  },
  drafts: {
    title: "Drafts",
    description:
      "Every draft you can open, across collections and Singles, last changed first.",
    // The time of the draft's last change, and who made it: a publish or an
    // unpublish is a change too, so the column never claims an edit.
    when: "Last changed",
    who: "Changed by",
    empty: "No drafts.",
    failed: "The drafts couldn't be read.",
  },
  scheduled: {
    title: "Scheduled",
    description:
      "What scheduled releases will still publish or unpublish, soonest first.",
    when: "Scheduled for",
    empty: "Nothing is scheduled.",
    failed: "What is scheduled couldn't be read.",
  },
};

/** What a scheduled release does to a row's document, in words. */
const ACTION_WORDS = { publish: "Publish", unpublish: "Unpublish" } as const;

/** A row's release, linked to its page; nothing for a document scheduled alone. */
function ReleaseCell({ row }: { row: ContentViewListRow }): JSX.Element | null {
  if (row.release === undefined) return null;
  return (
    <Link
      href={buildRoute(ROUTES.RELEASES_DETAIL, { id: row.release.id })}
      className="text-foreground underline-offset-4 hover:underline"
    >
      {row.release.title}
    </Link>
  );
}

/**
 * A View's column headings, in order: the document and where it lives, then
 * what the View adds (the scheduled action and its release, or who saved or
 * changed it last), then when. The table's header and its loading placeholder
 * both read this one list, so the placeholder has as many columns as the
 * table.
 */
function headingsOf(view: ContentViewName): string[] {
  const words = WORDS[view];
  return [
    "Title",
    "Collection",
    ...(view === "scheduled" ? ["Action", "Release"] : []),
    ...(words.who === undefined ? [] : [words.who]),
    words.when,
  ];
}

/** A View's rows as a table, its columns in the order `headingsOf` gives. */
function ViewTable({
  view,
  rows,
}: {
  view: ContentViewName;
  rows: ContentViewListRow[];
}): JSX.Element {
  const words = WORDS[view];
  const scheduled = view === "scheduled";
  const { formatDate } = useAdminDateFormatter();
  return (
    <DocumentTable caption={words.title} headings={headingsOf(view)}>
      {rows.map(row => (
        <TableRow key={row.key}>
          <DocumentCells title={row.title} href={row.href} where={row.where} />
          {scheduled ? (
            <TableCell>
              {row.action === undefined ? null : ACTION_WORDS[row.action]}
            </TableCell>
          ) : null}
          {scheduled ? (
            <TableCell>
              <ReleaseCell row={row} />
            </TableCell>
          ) : null}
          {words.who === undefined ? null : (
            <TableCell>{row.by ?? ""}</TableCell>
          )}
          <TableCell className="whitespace-nowrap text-muted-foreground">
            {formatDate(
              row.at,
              { dateStyle: "medium", timeStyle: "short" },
              ""
            )}
          </TableCell>
        </TableRow>
      ))}
    </DocumentTable>
  );
}

/**
 * One line saying part of the page could not be read, so rows may be
 * missing, with a way to read it again. Announced, as a failed read is.
 */
function IncompleteNote({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <div role="alert" className="flex items-center gap-3 text-sm">
      <span className="text-muted-foreground">
        Part of this list couldn&apos;t be read, so some rows may be missing.
      </span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function ContentViewList({
  view,
}: {
  view: ContentViewName;
}): JSX.Element {
  const words = WORDS[view];
  // The page shown: every page of the View is reachable, a page at a time.
  const [page, setPage] = useState(1);
  const { rows, hasNext, hasPrev, isLoading, error, incomplete, retry } =
    useContentViewPage({
      view,
      page,
      limit: PAGE_SIZE,
    });

  return (
    <div className="space-y-4 p-6">
      {/* The shared page header, so the title reads and looks as every page's does. */}
      <PageHeader title={words.title} description={words.description} />

      {/* A list that could not be read says so, never that it is empty. */}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {apiErrorMessage(error, words.failed)}
        </p>
      ) : incomplete &&
        !isLoading &&
        rows.length === 0 &&
        !hasPrev &&
        !hasNext ? (
        // Nothing listed, and part of the View unread: never "empty".
        <IncompleteNote onRetry={retry} />
      ) : !isLoading && rows.length === 0 && !hasPrev && !hasNext ? (
        <p className="text-sm text-muted-foreground">{words.empty}</p>
      ) : (
        <>
          {/* Part of this page could not be read: said above its rows, which
              may then leave some out. */}
          {incomplete && !isLoading ? <IncompleteNote onRetry={retry} /> : null}
          {/* A window the server read past without one row the reader may
              open is not the end of the View: it says so, and the pager
              still leads on. */}
          {isLoading ? (
            <DocumentListLoading
              label={`Loading ${words.title}`}
              columns={headingsOf(view).length}
            />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing you can open on this page.
            </p>
          ) : (
            <ViewTable view={view} rows={rows} />
          )}
          <ListPager
            label={`${words.title} pages`}
            page={page}
            hasPrev={hasPrev}
            hasNext={hasNext}
            onPage={setPage}
          />
        </>
      )}
    </div>
  );
}
