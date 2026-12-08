/**
 * The Schema changes list: the recent schema changes, newest first, each in
 * plain words (what changed and where, which way and by whom, when), a
 * failure marked and its reason given, with "Load more" at its end while
 * older changes remain. It draws; the words come from `schemaChangeWords`
 * and the rows from the page.
 *
 * @module components/features/schema-changes/SchemaChangesList
 */

import { Badge, Button } from "@nextlyhq/ui";
import type { JSX } from "react";

import { formatDateWithAdminTimezone } from "@admin/hooks/useAdminDateFormatter";
import { formatRelativeTime } from "@admin/lib/dashboard";
import type { JournalRow } from "@admin/services/journalApi";

import {
  schemaChangeWords,
  type EntityNames,
  type SchemaChangeState,
} from "./schema-change-words";

export interface SchemaChangesListProps {
  rows: JournalRow[];
  names: EntityNames;
  /** The instant "2m ago" is measured from, kept by the page's clock. */
  now: number;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}

/** The mark a change that did not simply work carries; none for one that did. */
const MARK: Partial<
  Record<
    SchemaChangeState,
    { label: string; variant: "destructive" | "info" | "default" }
  >
> = {
  failed: { label: "Failed", variant: "destructive" },
  running: { label: "In progress", variant: "info" },
  interrupted: { label: "Interrupted", variant: "destructive" },
  undone: { label: "Undone", variant: "default" },
};

function SchemaChangeItem({
  row,
  names,
  now,
}: {
  row: JournalRow;
  names: EntityNames;
  now: number;
}): JSX.Element {
  const words = schemaChangeWords(row, names);
  const mark = MARK[words.state];
  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">
          {words.title}
        </span>
        {mark && <Badge variant={mark.variant}>{mark.label}</Badge>}
      </div>
      <p className="text-xs text-muted-foreground">
        <span>{words.how}</span>
        {" · "}
        <time
          dateTime={row.startedAt}
          title={formatDateWithAdminTimezone(row.startedAt, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        >
          {formatRelativeTime(row.startedAt, now)}
        </time>
      </p>
      {words.problem && (
        <p className="text-xs text-destructive">{words.problem}</p>
      )}
    </li>
  );
}

export function SchemaChangesList({
  rows,
  names,
  now,
  hasMore,
  loadingMore,
  onLoadMore,
}: SchemaChangesListProps): JSX.Element {
  return (
    <div className="space-y-4">
      <ul
        aria-label="Schema changes"
        className="divide-y divide-border rounded-md border border-border bg-card"
      >
        {rows.map(row => (
          <SchemaChangeItem key={row.id} row={row} names={names} now={now} />
        ))}
      </ul>
      {hasMore && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </div>
  );
}
