/**
 * Grouped and timeline reads: the bounds on buckets and intervals, the window a timeline
 * reads, and the checks a timeline's anchor, interval and date column must pass.
 */

import type { SQL } from "drizzle-orm";

import { NextlyError } from "../../../../errors/nextly-error";
import type {
  ColumnDescriptor,
  SupportedDialect,
} from "../../../schema/services/field-column-descriptor";
import {
  timeseriesBoundOperand,
  timeseriesWindowIsStorable,
} from "../../query/timeseries-bucket";
import {
  bucketStartToDbText,
  isTimeseriesInterval,
  type TimeseriesInterval,
} from "../../query/timeseries-interval";

import type { FilteredReadParams } from "./read-params";

/**
 * How many buckets one grouped read may return.
 *
 * A group key with unbounded cardinality -- an id, a title, a timestamp --
 * produces one bucket per row, so an uncapped GROUP BY is a full table read
 * wearing an aggregate's name. The cap bounds the ANSWER, never the scan: the
 * database groups every matching row and this decides how many of the finished
 * buckets travel back.
 */
export const MAX_GROUP_BUCKETS = 50;

/**
 * How many intervals one timeseries may cover, and how many it covers by default.
 *
 * A timeseries is bounded by its WINDOW rather than by a cap on the answer, so
 * this bounds the read itself: the window's start becomes a lower bound on the
 * date column, which an index can serve. 366 covers a year of days without
 * letting an hourly request walk an unbounded history.
 */
const MAX_TIMESERIES_INTERVALS = 366;

const DEFAULT_TIMESERIES_INTERVALS = 30;

/**
 * Refuse a window anchor that is not a real instant.
 *
 * `new Date("nonsense")` is a `Date` the type accepts and whose `getTime()` is
 * `NaN`, so it survives to build bucket starts that render as `Invalid Date`.
 * What happens next differs per dialect -- MySQL refuses it while building the
 * bound, PostgreSQL and SQLite carry it into the statement or into
 * `toISOString`, which throws -- so the same bad input answers a named 400 on
 * one database and a generic 500 on the others.
 *
 * Checked inside the plan, so it lands after authorization and BEFORE the read
 * hooks: `beforeOperation` and `beforeRead` are ordinary user code that writes
 * audit rows and spends rate-limit budget, and a request that was never going
 * to be answered must not charge the caller for it.
 */
function assertUsableWindowAnchor(now: Date | undefined): void {
  if (now === undefined) return;
  if (now instanceof Date && Number.isFinite(now.getTime())) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "now",
        code: "TIMESERIES_WINDOW_INVALID",
        message: "The instant a timeseries window ends at must be a real date.",
      },
    ],
  });
}

/**
 * How many rows the database grouped into each bucket, keyed by its label.
 *
 * A row whose bucket is not text is dropped rather than coerced: every dialect
 * renders the bucket as a fixed-width string, so anything else means the
 * expression did not run as written and a coerced key would silently match no
 * generated interval.
 */
export function countedByBucket(
  rows: Array<{ bucket: unknown; total: number | string | null }>
): Map<string, number> {
  const counted = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.bucket === "string") {
      counted.set(row.bucket, Number(row.total ?? 0));
    }
  }
  return counted;
}

/**
 * `counted` with the rows grouped into the interval starting at `foldedStart`
 * added to the last interval's (`windowRowsEnd`): rows a database stored
 * rounded across the window's end, which the window's last interval counts.
 * The same counts when nothing is folded.
 */
export function foldedIntoLast(
  counted: Map<string, number>,
  lastStart: Date,
  foldedStart: Date | undefined
): Map<string, number> {
  if (foldedStart === undefined) return counted;
  const folded = counted.get(bucketStartToDbText(foldedStart)) ?? 0;
  if (folded === 0) return counted;
  const last = bucketStartToDbText(lastStart);
  const merged = new Map(counted);
  merged.set(last, (counted.get(last) ?? 0) + folded);
  return merged;
}

/**
 * Refuses a rows end that is not a real instant, as an anchor that is not one
 * is refused (`assertUsableWindowAnchor`).
 */
export function assertUsableRowsEnd(rowsEnd: Date | undefined): void {
  if (rowsEnd === undefined) return;
  if (rowsEnd instanceof Date && Number.isFinite(rowsEnd.getTime())) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "rowsEnd",
        code: "TIMESERIES_WINDOW_INVALID",
        message: "The instant a timeseries' rows end at must be a real date.",
      },
    ],
  });
}

/**
 * The ends of the window the dialect can actually compare against, or
 * `undefined` when the window cannot contain a storable instant at all.
 *
 * Both ends compare the COLUMN rather than the bucketing expression, so an
 * index over the date can serve them; no index covers a computed value. A bound
 * the dialect cannot represent is OMITTED: on MySQL an out-of-range operand
 * renders as NULL, and `column >= NULL` matches nothing, so the predicate meant
 * to bound the scan would empty the answer. Omitting it is sound because the
 * column cannot store an instant outside that range.
 *
 * Whether the read happens at all is decided from the RAW endpoints rather than
 * from how many of them rendered. Dropping both ends means the window either
 * misses the storable range or surrounds it, and the two want opposite answers:
 * the first has nothing to read, while the second must scan unbounded because
 * every stored row falls inside it.
 *
 * Answers the OPERANDS rather than the comparisons, so the comparison is built
 * where the column still carries the type the schema gave it.
 */
export function windowScope(
  window: Date[],
  end: Date,
  dialect: SupportedDialect
): { from?: Date | SQL; to?: Date | SQL } | undefined {
  const start = window[0];
  if (!timeseriesWindowIsStorable(start, end, dialect)) return undefined;
  const from = timeseriesBoundOperand(start, dialect);
  const to = timeseriesBoundOperand(end, dialect, "end");
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

/**
 * The read this timeline resolves its rows through.
 *
 * The date key travels as `groupBy`, so every refusal a grouped read already
 * makes applies unchanged: a field carrying a read rule, any spelling of it,
 * the owner column, a key naming no column. The two `require` flags move the
 * timeline's own preconditions inside the plan, where they land after
 * collection authorization and before the read hooks.
 *
 * `releaseNow` takes the REQUEST's clock, never the window anchor. Whether a
 * scheduled release has happened is a fact about the world at the moment of the
 * read, where the anchor is a reporting parameter the caller chooses -- so
 * anchoring a window on a future instant would make a draft scheduled for that
 * date count as published, and a timeline could then report rows an ordinary
 * read still hides. They are the same instant whenever the caller states no
 * anchor of its own, which is what keeps a release becoming due mid-read from
 * leaving the labels describing a later window than the row filter admitted.
 */
export function timelineReadPlanRequest(
  params: FilteredReadParams & { dateField: string; interval: unknown },
  anchor: Date,
  requestNow: Date
): FilteredReadParams {
  return {
    ...params,
    groupBy: params.dateField,
    requireTimestampGroupKey: true,
    requireBucketableInterval: true,
    now: anchor,
    releaseNow: params.releaseNow ?? requestNow,
  };
}

/**
 * The refusals a timeline makes before the read hooks run.
 *
 * Grouped into one step because they share a reason as well as a position:
 * each rejects a request that was never going to be answered, and
 * `beforeOperation` and `beforeRead` are ordinary user code that writes audit
 * rows and spends rate-limit budget. They sit after collection authorization,
 * so an untrusted caller naming a bad interval gets the access refusal rather
 * than a detailed validation response that confirms the collection exists.
 */
export function assertTimelinePreconditions(params: FilteredReadParams): void {
  assertUsableWindowAnchor(params.now);
  if (params.requireBucketableInterval === true) {
    assertBucketableInterval(params.interval);
  }
}

/** The interval, refused unless an expression exists for it. */
export function assertBucketableInterval(value: unknown): TimeseriesInterval {
  if (isTimeseriesInterval(value)) return value;
  throw NextlyError.validation({
    errors: [
      {
        path: "interval",
        code: "TIMESERIES_INTERVAL_UNSUPPORTED",
        message: `"${String(value)}" is not an interval a timeseries can bucket by.`,
      },
    ],
  });
}

/**
 * How many intervals the window covers, within the documented bound.
 *
 * `Number.isFinite` first, for the reason the bucket cap checks it: `Math.trunc`,
 * `Math.max` and `Math.min` all PRESERVE `NaN`, so a computed count arriving as
 * one would reach the window builder and throw rather than fall back to the
 * documented default.
 */
export function boundedIntervalCount(requested: unknown): number {
  if (!Number.isFinite(requested)) return DEFAULT_TIMESERIES_INTERVALS;
  return Math.min(
    Math.max(1, Math.trunc(requested as number)),
    MAX_TIMESERIES_INTERVALS
  );
}

/**
 * Refuse a timeline over a column that does not store a date.
 *
 * Judged by the column's declared SHAPE rather than by the field's type name,
 * so a plugin field storing a timestamp is bucketable on the same terms as a
 * built-in one.
 */
export function assertDateColumn(
  descriptor: ColumnDescriptor | undefined,
  dateField: string
): void {
  if (descriptor?.kind === "timestamp") return;
  throw NextlyError.validation({
    errors: [
      {
        path: `dateField.${dateField}`,
        code: "FIELD_NOT_A_DATE",
        message: `"${dateField}" does not store a date, so its rows cannot be placed on a timeline.`,
      },
    ],
  });
}

/** How many rows fall in each interval of a window, oldest interval first. */
export interface TimeseriesPoints {
  points: { start: string; count: number }[];
  interval: TimeseriesInterval;
}

/** Distinct values of one field with how many rows carry each. */
export interface GroupedRows {
  buckets: { value: string | null; count: number }[];
  /**
   * Whether buckets were left out because the cap was reached.
   *
   * Reported for the reason `atLeast` is reported on a bounded count: a chart
   * that silently omits categories reads as the whole picture, and a reader
   * acts on the category it shows as largest.
   */
  truncated: boolean;
}
