"use client";

/**
 * The queue's list: the loaded pages flattened into one sequence, grouped by
 * the document each field belongs to, with what the server could not check
 * named above it rather than swallowed.
 *
 * A field is a button, not a link: selecting one swaps the item beside the
 * list, which is not a navigation the router owns — and the queue asks before
 * a selection leaves unsaved words behind, which an anchor could not do.
 *
 * @module components/features/translations/queue/QueueList
 */

import type { JSX } from "react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Skeleton,
} from "@admin/components/ui";
import { cn } from "@admin/lib/utils";

import {
  flattenQueueItems,
  itemKeyOf,
  type QueueDocumentFields,
  type QueueItemKey,
} from "./queue-items";

/** Why each kind of work is on the list, in the words the field states use. */
const STATE_MARK: Record<string, string> = {
  missing: "Missing",
  outOfDate: "Out of date",
  mayBeOutOfDate: "May be out of date",
};

function ListSkeleton(): JSX.Element {
  return (
    <div
      className="flex flex-col gap-2 p-1"
      role="status"
      aria-label="Loading the queue"
    >
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  );
}

/**
 * Names the sources this answer did not cover, or renders nothing.
 *
 * Named rather than swallowed: a queue that silently omits a source reads as
 * "nothing to do there", which is indistinguishable from the truth at a
 * glance and is the only way this screen can lie. The wording states the
 * OMISSION and not a cause, because the server reports three through one
 * field — the page after a failed read, a read that failed, a count that
 * could not be trusted — and one sentence covers all three without claiming
 * any of them.
 */
function NotConsultedNotice({
  sources,
}: {
  sources: string[];
}): JSX.Element | null {
  if (sources.length === 0) return null;
  return (
    <Alert>
      <AlertTitle>Not everything was checked</AlertTitle>
      <AlertDescription>
        These collections were left out of this answer: {sources.join(", ")}.
        That happens when a collection can&rsquo;t be read just now. Reload to
        see whether it was temporary.
      </AlertDescription>
    </Alert>
  );
}

/**
 * Sources that cannot answer the out-of-date half of the question, and what to
 * do about it. A second notice rather than more names in the first, because
 * the remedy differs: reloading changes nothing here, and the operator would
 * loop. On the All filter a source may be named here AND hold listed rows —
 * its missing half is honest; only its out-of-date half cannot be told.
 */
function CannotAnswerNotice({
  sources,
  remedy,
}: {
  sources: string[];
  remedy: "migrate" | "sync" | undefined;
}): JSX.Element | null {
  if (sources.length === 0) return null;
  return (
    <Alert>
      <AlertTitle>Some collections can&rsquo;t be fully checked yet</AlertTitle>
      <AlertDescription>
        These collections don&rsquo;t record when each language was last
        written, so nothing can tell whether their translations have fallen
        behind: {sources.join(", ")}.{" "}
        {remedy === "sync" ? (
          <>
            Restart the app (or re-run <code>nextly db:sync</code>) to add it
          </>
        ) : (
          <>
            Run <code>nextly migrate</code> to add it
          </>
        )}{" "}
        — after that their languages are compared like everything else. Existing
        translations keep working in the meantime.
      </AlertDescription>
    </Alert>
  );
}

interface QueueListProps {
  /** The pages that have arrived, in order. */
  pages: readonly {
    documents: QueueDocumentFields[];
    meta: {
      total: number;
      nextCursor?: string;
      notConsulted?: string[];
      unanswerable?: string[];
      unanswerableRemedy?: "migrate" | "sync";
    };
  }[];
  /** The selected item, or none while nothing is selected. */
  selected: QueueItemKey | undefined;
  /** Keys served earlier in this run and dropped locally, still in flight. */
  removedKeys: ReadonlySet<string>;
  isLoading: boolean;
  isError: boolean;
  errorMessage: string | undefined;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  onLoadMore: () => void;
  onSelect: (item: QueueItemKey) => void;
}

export function QueueList({
  pages,
  selected,
  removedKeys,
  isLoading,
  isError,
  errorMessage,
  isFetchingNextPage,
  hasNextPage,
  onLoadMore,
  onSelect,
}: QueueListProps): JSX.Element {
  // A first read that failed has nothing to show, so the error stands alone.
  // Once a page has arrived, a failed read keeps it on screen and the error
  // is said under its rows: the query still holds those pages, and Load more,
  // offered while the last page names a next one, asks again.
  if (isError && pages.length === 0) {
    return (
      <p
        role="alert"
        className="px-1 py-8 text-center text-sm text-muted-foreground"
      >
        Couldn&rsquo;t load the queue. {errorMessage}
      </p>
    );
  }
  const documents = pages.flatMap(page => page.documents);
  const meta = pages[pages.length - 1]?.meta;
  const items = flattenQueueItems(documents).filter(
    item => !removedKeys.has(itemKeyOf(item))
  );

  if (isLoading && documents.length === 0) return <ListSkeleton />;

  const loadMore = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isFetchingNextPage}
      onClick={onLoadMore}
    >
      {isFetchingNextPage ? "Loading…" : "Load more"}
    </Button>
  );
  const failed = isError ? (
    <p role="alert" className="px-1 text-sm text-muted-foreground">
      Couldn&rsquo;t load the queue. {errorMessage}
      {hasNextPage ? " Select Load more to try again." : null}
    </p>
  ) : null;

  if (items.length === 0) {
    // Said, rather than shown as an empty list. And "nothing" is a claim about
    // EVERYTHING, so it is qualified the worklist's empty state qualifies it:
    // with sources left unconsulted, no rows is the one result that cannot be
    // distinguished from work nobody checked for. A page can arrive with no
    // fields and still name a next one, so while the cursor says more is
    // known, the list says only that the loaded items hold nothing.
    const checked = (meta?.notConsulted?.length ?? 0) === 0;
    return (
      <div className="flex flex-col gap-4">
        <NotConsultedNotice sources={meta?.notConsulted ?? []} />
        <CannotAnswerNotice
          sources={meta?.unanswerable ?? []}
          remedy={meta?.unanswerableRemedy}
        />
        <p className="px-1 py-8 text-center text-sm text-muted-foreground">
          {hasNextPage
            ? "Nothing left in the loaded items. More may follow."
            : checked
              ? "Nothing is left to translate here."
              : "Nothing was found in the sources that could be checked."}
        </p>
        {failed}
        {hasNextPage ? loadMore : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <NotConsultedNotice sources={meta?.notConsulted ?? []} />
      <CannotAnswerNotice
        sources={meta?.unanswerable ?? []}
        remedy={meta?.unanswerableRemedy}
      />
      <ol aria-label="Translation work" className="flex flex-col">
        {documents.map(row => {
          const fields = flattenQueueItems([row]).filter(
            item => !removedKeys.has(itemKeyOf(item))
          );
          if (fields.length === 0) return null;
          return (
            <li
              key={`${row.collection}:${row.id}`}
              className="border-b border-border py-2 last:border-b-0"
            >
              <p className="flex min-w-0 items-baseline gap-2 px-1 pb-1">
                <span className="truncate text-sm font-medium">
                  {row.title}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {row.collectionLabel}
                </span>
              </p>
              <ul className="flex flex-col">
                {fields.map(item => {
                  const key = itemKeyOf(item);
                  const active =
                    selected !== undefined && itemKeyOf(selected) === key;
                  return (
                    <li key={key}>
                      {/* Named for the field AND its state AND the document:
                          reached by keyboard, this button is read without its
                          group, and titles are not unique across collections.
                          The name starts with the words the button shows, so
                          a person who says what they see reaches it. The two
                          words are separated by a space of their own: set
                          apart by layout alone, they read as one word that is
                          in no name. */}
                      <button
                        type="button"
                        aria-pressed={active}
                        aria-label={`${item.fieldLabel}, ${STATE_MARK[item.state] ?? item.state}, ${item.title}, in ${item.collectionLabel}`}
                        onClick={() => onSelect(item)}
                        className={cn(
                          "flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm",
                          "hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                          active && "bg-muted"
                        )}
                      >
                        <span className="truncate">{item.fieldLabel}</span>{" "}
                        {/* A missing value is a filled chip, an out-of-date one an outlined chip. */}
                        <Badge
                          // A quiet chip for work nobody has written yet and a
                          // bare outline for work that has, each a look the
                          // admin's badge has.
                          variant={
                            item.state === "missing" ? "default" : "outline"
                          }
                          className="shrink-0"
                        >
                          {STATE_MARK[item.state] ?? item.state}
                        </Badge>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ol>
      {failed}
      {hasNextPage
        ? loadMore
        : !isError &&
          documents.length > 0 && (
            <p className="px-1 text-xs text-muted-foreground">
              {meta?.total !== undefined && meta.total > items.length
                ? `End of the loaded items — ${items.length} shown of about ${meta.total} documents with work.`
                : "Nothing further is known to need work."}
            </p>
          )}
    </div>
  );
}
