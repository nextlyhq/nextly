"use client";

/**
 * The recent-jobs table.
 *
 * The parent owns the window size and the status filter, and every change is
 * reported back. Each row says who last retried or cancelled its job, or that
 * a sweep runs by itself, under the job's name, and ends in the job's own
 * "…" menu (`JobRowActions`). The screen is shown only to people who may
 * manage background jobs, the permission Retry and Cancel need too.
 *
 * There is no pagination, because the endpoint has none to offer — it answers "the most recent N" over a table that is
 * pruned behind you, and a page number into that is a promise it cannot keep.
 */

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import type React from "react";
import { useMemo, useRef } from "react";

import { useMeasuredWidth } from "@admin/components/shared/preview/useMeasuredWidth";
import { DataTableView } from "@admin/components/ui/table/data-table";
import type { NextlyColumn } from "@admin/components/ui/table/data-table";
import {
  JOB_DISPLAY_STATUSES,
  JOB_WINDOW_SIZES,
  type JobDisplayStatus,
  type JobListItem,
  type JobWindowSize,
} from "@admin/types/jobs";

import { jobRowNote } from "./job-action-words";
import { JobRowActions } from "./JobRowActions";
import {
  dueAt,
  formatJobAge,
  formatJobPastAge,
  formatJobTimestamp,
  JobStatusBadge,
  jobStatusPresentation,
} from "./jobStatus";

/** Sentinel for the "no filter" option (Radix Select forbids an empty value). */
const ALL = "all" as const;

/** Longer than this and the cell offers to expand rather than clipping. */
const ERROR_INLINE_LIMIT = 90;

/**
 * A recorded error, readable on every input device.
 *
 * A clipped line with the full text in `title` reads fine with a mouse and is
 * unreadable without one: touch devices have no reliable hover, so the only
 * complete copy was unreachable on exactly the screens an operator checks a
 * queue from. A short error is shown whole and wrapped; a long one becomes a
 * native disclosure, which is operable by pointer, touch and keyboard alike and
 * needs no script.
 */
const JobErrorCell: React.FC<{ error: string | null }> = ({ error }) => {
  if (error === null) {
    return <span className="text-sm text-muted-foreground">-</span>;
  }
  if (error.length <= ERROR_INLINE_LIMIT) {
    return (
      <span className="block max-w-80 font-mono text-xs break-words text-muted-foreground">
        {error}
      </span>
    );
  }
  return (
    <details className="group max-w-80">
      {/*
        The summary must stay operable in BOTH states. Hiding every child on
        open left an empty control: nothing to click to collapse it, and nothing
        for a screen reader to announce it as. So the preview collapses and the
        label SWAPS rather than disappearing.
      */}
      <summary className="cursor-pointer list-none font-mono text-xs text-muted-foreground marker:content-none">
        <span className="line-clamp-2 break-words group-open:hidden">
          {error}
        </span>
        <span className="underline underline-offset-2 group-open:hidden">
          Show full error
        </span>
        <span className="hidden underline underline-offset-2 group-open:inline">
          Hide full error
        </span>
      </summary>
      <span className="mt-1 block font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
        {error}
      </span>
    </details>
  );
};

/**
 * Each column's width, in pixels. Laid out by these rather than by what the
 * rows hold, the table fits a wide screen with each row's "…" menu in view:
 * laid out by its content, a long error or a long "who acted" line pushed
 * the menus past the right edge, out of sight until the table was scrolled.
 * Long words and errors wrap inside their column instead.
 */
const COLUMN_WIDTH = {
  status: 132,
  slug: 232,
  attemptCount: 100,
  lastError: 248,
  dueAt: 104,
  updatedAt: 132,
  actions: 68,
} as const;

/**
 * The content width, in pixels, from which the table shows every column.
 * Narrower, as beside the settings menu at 1024 px, it drops Attempts and Due
 * (Due moves under the job's name), as the agreed design draws it, so the
 * table fits without scrolling sideways and a row's name stays in view while
 * its menu is open.
 */
const WIDE_TABLE_MIN = 960;

/** Each column's width in the narrower table, which has five. */
const MID_COLUMN_WIDTH = {
  status: 124,
  slug: 168,
  lastError: 172,
  updatedAt: 120,
  actions: 68,
} as const;

/**
 * The job's name, with the line saying who last acted (or that a sweep runs
 * by itself) and, where the table has no Due column, when it is due.
 */
function JobNameCell({
  row,
  now,
  viewerId,
  showDue,
}: {
  row: JobListItem;
  now: Date;
  viewerId: string | null;
  showDue: boolean;
}): React.JSX.Element {
  const note = jobRowNote(row, now, viewerId);
  const due = showDue ? dueAt(row) : null;
  return (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium break-words text-foreground">
        {row.slug}
      </span>
      {note !== null && (
        <span className="text-xs text-muted-foreground">{note}</span>
      )}
      {due !== null && (
        <span
          className="text-xs text-muted-foreground"
          title={formatJobTimestamp(due)}
        >
          Due {formatJobAge(due, now)}
        </span>
      )}
    </span>
  );
}

/**
 * The table's columns: all seven where the table is `wide`, and without
 * Attempts and Due where it is not. Ages are measured against `now`, and the
 * signed-in person's own actions say "you" (`viewerId`).
 */
function jobColumns(
  now: Date,
  viewerId: string | null,
  wide: boolean
): NextlyColumn<JobListItem>[] {
  const width = wide ? COLUMN_WIDTH : { ...COLUMN_WIDTH, ...MID_COLUMN_WIDTH };
  const all: NextlyColumn<JobListItem>[] = [
    {
      name: "status",
      header: "Status",
      width: width.status,
      cell: ({ row }) => <JobStatusBadge status={row.status} />,
    },
    {
      name: "slug",
      header: "Job",
      width: width.slug,
      cell: ({ row }) => (
        <JobNameCell row={row} now={now} viewerId={viewerId} showDue={!wide} />
      ),
    },
    {
      name: "attemptCount",
      header: "Attempts",
      width: width.attemptCount,
      hideOnMobile: true,
      cell: ({ row }) => (
        <span className="text-sm tabular-nums text-muted-foreground">
          {row.attemptCount}
        </span>
      ),
    },
    {
      // Kept in the card view. `hideOnMobile` does not truncate a column, it
      // REMOVES it, so hiding this one leaves a phone showing that a job
      // failed with no way to read why — the single fact this screen exists
      // to deliver.
      name: "lastError",
      header: "Last error",
      width: width.lastError,
      cell: ({ row }) => <JobErrorCell error={row.lastError} />,
    },
    {
      name: "dueAt",
      header: "Due",
      width: width.dueAt,
      hideOnMobile: true,
      cell: ({ row }) => {
        const due = dueAt(row);
        return due === null ? (
          <span className="text-sm text-muted-foreground">-</span>
        ) : (
          <span
            className="text-sm text-muted-foreground"
            title={formatJobTimestamp(due)}
          >
            {formatJobAge(due, now)}
          </span>
        );
      },
    },
    {
      name: "updatedAt",
      header: "Last activity",
      width: width.updatedAt,
      cell: ({ row }) => (
        <span
          className="text-sm text-muted-foreground"
          title={formatJobTimestamp(row.updatedAt)}
        >
          {formatJobPastAge(row.updatedAt, now)}
        </span>
      ),
    },
    {
      // The row's own menu rather than the table's: the table names every
      // row's menu "Row actions", and this one says which job it is for.
      name: "actions",
      header: <span className="sr-only">Actions</span>,
      hideLabelOnMobile: true,
      align: "right",
      width: width.actions,
      // At the row's end in the table, and at the card's right edge on a
      // phone, where the card draws the cell without its label.
      cell: ({ row }) => (
        <span className="flex justify-end">
          <JobRowActions job={row} now={now} />
        </span>
      ),
    },
  ];
  return wide
    ? all
    : all.filter(col => col.name !== "attemptCount" && col.name !== "dueAt");
}

export interface JobsTableProps {
  rows: JobListItem[];
  isLoading?: boolean;
  /** Active status filter; undefined means every status. */
  status?: JobDisplayStatus;
  windowSize: JobWindowSize;
  /** The instant ages are measured against, so a test can fix it. */
  now: Date;
  onStatusChange: (status?: JobDisplayStatus) => void;
  onWindowSizeChange: (size: JobWindowSize) => void;
  /**
   * The signed-in person's id, so their own Retry and Cancel read "by you";
   * `null` while it isn't known.
   */
  viewerId?: string | null;
}

export const JobsTable: React.FC<JobsTableProps> = ({
  rows,
  isLoading = false,
  status,
  windowSize,
  now,
  onStatusChange,
  onWindowSizeChange,
  viewerId = null,
}) => {
  const tableBox = useRef<HTMLDivElement>(null);
  const boxWidth = useMeasuredWidth(tableBox);
  // Unmeasured (no layout yet, or a test) reads as wide: every column.
  const wide = boxWidth === null || boxWidth >= WIDE_TABLE_MIN;
  const columns = useMemo(
    () => jobColumns(now, viewerId, wide),
    [now, viewerId, wide]
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <label
            className="text-sm text-muted-foreground"
            htmlFor="job-status-filter"
          >
            Status
          </label>
          <Select
            value={status ?? ALL}
            onValueChange={next =>
              onStatusChange(
                next === ALL ? undefined : (next as JobDisplayStatus)
              )
            }
          >
            <SelectTrigger id="job-status-filter" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All statuses</SelectItem>
              {JOB_DISPLAY_STATUSES.map(value => (
                <SelectItem key={value} value={value}>
                  {jobStatusPresentation(value).label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <label
            className="text-sm text-muted-foreground"
            htmlFor="job-window-size"
          >
            Show
          </label>
          <Select
            value={String(windowSize)}
            onValueChange={next =>
              onWindowSizeChange(Number(next) as JobWindowSize)
            }
          >
            <SelectTrigger id="job-window-size" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {JOB_WINDOW_SIZES.map(size => (
                <SelectItem key={size} value={String(size)}>
                  {size} rows
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div ref={tableBox}>
        <DataTableView<JobListItem>
          columns={columns}
          rows={rows}
          // Declared rather than left to the reflective fallback, which the admin
          // conventions require and which keeps row identity part of this table's
          // contract instead of a property of whatever shape the row has today.
          getRowId={row => row.id}
          loading={isLoading}
          ariaLabel="Background jobs"
          emptyMessage={
            status === undefined
              ? "No background jobs have run recently."
              : `No ${jobStatusPresentation(status).label.toLowerCase()} jobs in this window.`
          }
        />
      </div>
    </div>
  );
};
