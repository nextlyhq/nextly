/**
 * The Activity log's export: the rows a reader's filtered view holds, written
 * as a CSV or a `nextly-activity/1` JSON file while the log is walked.
 *
 * The export is a reader of the read. Its pages are the read's own pages, so
 * which rows it holds, in what order, and which fields an owner alone is
 * given are decided where the list decides them, and nowhere here. This
 * module only writes pages it is handed.
 *
 * Memory stays bounded by the stream's demand: a page is read only when its
 * reader asks for more, and each page is written out whole before the next is
 * read, so no more than one page is ever held ahead of what was taken.
 *
 * Independent of HTTP: the route answers with the stream, and anything else
 * that can read a stream (a file on disk) can take it the same way.
 *
 * @module domains/audit/activity-export
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import { normalizeTimestampsInPayload } from "../../shared/lib/date-formatting";

import { csvHeader, csvRecord } from "./activity-export-csv";
import {
  ACTIVITY_EXPORT_FORMAT,
  type ActivityExportFormat,
} from "./activity-export-format";
import type { ActivityLogItem, ActivityLogPage } from "./activity-log-read";
import type { AuditLogWriter } from "./audit-log-writer";

/** Where an export's pages come from: the read, walked by its cursor. */
export interface ActivityExportPages {
  /** The first page, read before the export answers, so a refusal is not a file. */
  first: ActivityLogPage;
  /** The page after the cursor `before`, as the read answers it. */
  next(before: string): Promise<ActivityLogPage>;
}

/** What an export is made of, besides its pages. */
export interface ActivityExportOptions {
  format: ActivityExportFormat;
  /** Whether the reader is an owner: the IP address and browser are theirs alone. */
  owner: boolean;
  /** The filters, as the read parsed them. */
  filters: Record<string, unknown>;
  /** When the export began. */
  exportedAt: Date;
  /** The site's time zone, or null for UTC: the list's own. */
  timezone: string | null;
}

/** A UTF-8 byte-order mark, so a spreadsheet opens accented names as written. */
const BYTE_ORDER_MARK = "\uFEFF";

/** How one format writes the parts of a file. */
interface ExportWriter {
  head(): string;
  row(item: ActivityLogItem, first: boolean): string;
  tail(incomplete: boolean): string;
}

/** The CSV file: a header, then a record per row. */
function csvWriter(owner: boolean): ExportWriter {
  return {
    head: () => `${BYTE_ORDER_MARK}${csvHeader(owner)}`,
    row: item => csvRecord(item, owner),
    tail: () => "",
  };
}

/**
 * The `nextly-activity/1` file: the envelope's head with `format` first, a
 * row to a line, then the trailer, whose `complete` is written only once the
 * last row has been.
 */
function jsonWriter(options: ActivityExportOptions): ExportWriter {
  return {
    head: () => {
      const head = JSON.stringify(
        normalizeTimestampsInPayload(
          {
            format: ACTIVITY_EXPORT_FORMAT,
            exportedAt: options.exportedAt.toISOString(),
            filters: options.filters,
            owner: options.owner,
          },
          options.timezone
        )
      );
      // The head without its closing brace, so the rows go inside it.
      return `${head.slice(0, -1)},"rows":[`;
    },
    row: (item, first) => `${first ? "\n" : ",\n"}${JSON.stringify(item)}`,
    tail: incomplete =>
      `\n],"incomplete":${String(incomplete)},"complete":true}\n`,
  };
}

/**
 * An item as the export writes it: its times in the site's zone, as the
 * list's answer gives them, and without the owner-only fields for anyone but
 * an owner, so a reader whose authority changed during the walk never gets
 * a column their file's header does not have.
 */
function exportedItem(
  item: ActivityLogItem,
  options: ActivityExportOptions
): ActivityLogItem {
  const formatted = normalizeTimestampsInPayload(
    item,
    options.timezone
  ) as ActivityLogItem;
  if (options.owner) return formatted;
  const { ipAddress: _ip, userAgent: _browser, ...rest } = formatted;
  return rest;
}

/**
 * The export as a stream of bytes, pulled a page at a time.
 *
 * Each pull writes one page and reads the next only when its reader asks
 * again: the stream holds no queue of its own (a high-water mark of none), so
 * nothing is read ahead of demand. A page that fails ends the stream with its
 * error rather than closing it, so a reader never takes a cut file for a
 * whole one. A reader that cancels stops the walk.
 */
export function activityExportStream(
  pages: ActivityExportPages,
  options: ActivityExportOptions
): ReadableStream<Uint8Array> {
  const writer =
    options.format === "csv" ? csvWriter(options.owner) : jsonWriter(options);
  const encoder = new TextEncoder();
  let held: ActivityLogPage | undefined = pages.first;
  let before: string | undefined;
  let started = false;
  let rows = 0;
  let incomplete = false;
  let stopped = false;

  /** The next page: the one held, or the read's page after the cursor. */
  const nextPage = async (): Promise<ActivityLogPage> => {
    if (held !== undefined) {
      const page = held;
      held = undefined;
      return page;
    }
    // Only a page that said more follows, with its cursor, is followed by
    // another pull: a pull with neither is no walk to continue.
    if (before === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "activity-export-read-past-the-end" },
      });
    }
    return pages.next(before);
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          let text = "";
          if (!started) {
            text = writer.head();
            started = true;
          }
          const page = await nextPage();
          if (stopped) return;
          for (const item of page.items) {
            text += writer.row(exportedItem(item, options), rows === 0);
            rows += 1;
          }
          incomplete ||= page.incomplete;
          if (page.hasNext) {
            // A page that says more follows but gives no way to it would
            // end the file early and call it whole.
            if (page.nextBefore === undefined) {
              throw NextlyError.internal({
                logContext: { reason: "activity-export-page-without-cursor" },
              });
            }
            before = page.nextBefore;
            controller.enqueue(encoder.encode(text));
            return;
          }
          text += writer.tail(incomplete);
          controller.enqueue(encoder.encode(text));
          controller.close();
        } catch (error) {
          // Past the first byte there is no error answer left: ending the
          // stream with the error is it, and the file is never complete.
          getNextlyLogger().warn({
            msg: "An Activity log export stopped before it finished.",
            format: options.format,
            rows,
            error: error instanceof Error ? error.message : String(error),
          });
          controller.error(error);
        }
      },
      cancel() {
        stopped = true;
      },
    },
    { highWaterMark: 0 }
  );
}

/** Who exported, and how, as the export's row records it. */
export interface ActivityExportRecord {
  actorUserId: string;
  format: ActivityExportFormat;
  filters: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Records that `record.actorUserId` began an export: one row, written before
 * the file's first byte leaves.
 *
 * Strict, unlike most security rows: an export whose record cannot be stored
 * is refused rather than sent, since the row is the only trace a file of
 * the log's personal data left the site.
 */
export async function recordActivityExport(
  writer: AuditLogWriter,
  record: ActivityExportRecord
): Promise<void> {
  await writer.write(
    {
      kind: "activity-log-exported",
      actorKind: "staff",
      actorUserId: record.actorUserId,
      ipAddress: record.ipAddress,
      userAgent: record.userAgent,
      metadata: { format: record.format, filters: record.filters },
    },
    { strict: true }
  );
}
