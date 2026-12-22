/**
 * One of the Content panel's Views as a page: its rows across every
 * collection and Single the reader may read, each naming its document (a link
 * to it), where it lives and when, and what the View adds: who edited it last
 * (Drafts), who saved it (Recently edited), or what a scheduled release will
 * do to it, and which release carries it (Scheduled). The pages are walked
 * one at a time, as the waiting view walks its own.
 *
 * @module components/features/content/views/ContentViewList
 */
import { Button, PageHeader } from "@nextlyhq/ui";
import { useState, type JSX } from "react";

import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import {
  type ContentViewListRow,
  useContentViewPage,
} from "@admin/hooks/queries/useContentViews";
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
      "Every draft you can open, across collections and Singles, last edited first.",
    when: "Last edited",
    who: "Edited by",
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

export function ContentViewList({
  view,
}: {
  view: ContentViewName;
}): JSX.Element {
  const words = WORDS[view];
  const scheduled = view === "scheduled";
  // The page shown: every page of the View is reachable, a page at a time.
  const [page, setPage] = useState(1);
  const { rows, hasNext, hasPrev, isLoading, error } = useContentViewPage({
    view,
    page,
    limit: PAGE_SIZE,
  });
  const { formatDate } = useAdminDateFormatter();

  return (
    <div className="space-y-4 p-6">
      {/* The shared page header, so the title reads and looks as every page's does. */}
      <PageHeader title={words.title} description={words.description} />

      {/* A list that could not be read says so, never that it is empty. */}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {apiErrorMessage(error, words.failed)}
        </p>
      ) : !isLoading && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{words.empty}</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <caption className="sr-only">{words.title}</caption>
              <thead className="bg-muted text-left text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Title
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Collection
                  </th>
                  {scheduled ? (
                    <>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Action
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Release
                      </th>
                    </>
                  ) : null}
                  {words.who === undefined ? null : (
                    <th scope="col" className="px-3 py-2 font-medium">
                      {words.who}
                    </th>
                  )}
                  <th scope="col" className="px-3 py-2 font-medium">
                    {words.when}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.key} className="border-t border-border">
                    <td className="px-3 py-2">
                      <Link
                        href={row.href}
                        className="font-medium text-foreground underline-offset-4 hover:underline"
                      >
                        {row.title}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {row.where}
                    </td>
                    {scheduled ? (
                      <>
                        <td className="px-3 py-2">
                          {row.action === undefined
                            ? null
                            : ACTION_WORDS[row.action]}
                        </td>
                        <td className="px-3 py-2">
                          <ReleaseCell row={row} />
                        </td>
                      </>
                    ) : null}
                    {words.who === undefined ? null : (
                      <td className="px-3 py-2">{row.by ?? ""}</td>
                    )}
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {formatDate(
                        row.at,
                        { dateStyle: "medium", timeStyle: "short" },
                        ""
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasPrev || hasNext ? (
            <nav
              aria-label={`${words.title} pages`}
              className="flex items-center justify-between"
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasPrev}
                onClick={() => setPage(current => Math.max(1, current - 1))}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">Page {page}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasNext}
                onClick={() => setPage(current => current + 1)}
              >
                Next
              </Button>
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
