/**
 * The cache tag stale marks: which cache tags a revalidate profile marked
 * stale, kept in the site's database so every instance serves the entries
 * carrying them stale while they refresh.
 *
 * `revalidateTag(tag, "max")`, or any profile with a positive `expire`, asks
 * Next.js for stale-while-revalidate: serve the old entry and refresh it in
 * the background until `expire` passes, then drop it. The expiry ledger keeps
 * one time per tag, which cannot hold such a window, so a profile's mark is
 * kept here instead, apart from the ledger: an immediate expiry (Nextly's own
 * writes, `updateTag`, `{ expire: 0 }`) never comes here, and its path through
 * the ledger is unchanged.
 *
 * A row holds three times, on the database's clock (see the schema): when the
 * latest mark was made (`staleAt`), when its window ends (`staleExpiresAt`),
 * and an earlier window that has ended (`goneBefore`). {@link staleVerdict}
 * says what they make of an entry, and {@link mergeStaleMark} how a new mark
 * joins a row, which the upsert below does in SQL on each dialect.
 *
 * A database that has not run `nextly migrate` since the table was added has
 * no table yet. The store then reports itself unavailable, warning once, and
 * the handlers expire the tags at once instead, as before the table existed.
 *
 * @module runtime/cache/tag-stale-marks
 */
// The store follows the expiry ledger's shape (the database's clock read
// before a keyed upsert, keyed lookups in batches, an index-backed prune in
// batches), written out again here rather than shared with it, so the ledger's
// code, which every immediate expiry goes through, is left as it was.
// fallow-ignore-file code-duplication
import {
  and,
  asc,
  count,
  inArray,
  lt,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";

import { tablePresence } from "../../domains/dashboard/table-presence";
import { databaseNowMs } from "../../domains/limits/store-clock";
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability/logger";
import {
  CACHE_TAG_STALE_MARKS_TABLE,
  cacheTagStaleMarksTables,
} from "../../schemas/cache-tag-stale-marks";
import { affectedRowCount } from "../../shared/lib/affected-row-count";

import {
  LEDGER_RETENTION_MS,
  tagExpiryId,
  type LedgerDb,
  type TagExpiryLedgerAdapter,
} from "./tag-expiry-ledger";

/**
 * The longest window a mark keeps. The handlers serve no entry older than the
 * ledger keeps an expiry, so a longer window could never be used: `"max"`,
 * which asks Next.js for a year, keeps its entries stale for this long at most.
 */
export const STALE_WINDOW_CAP_MS = LEDGER_RETENTION_MS;

/** Rows removed per statement, and statements per prune by default, as the ledger's. */
const PRUNE_BATCH = 1000;
const PRUNE_MAX_BATCHES = 100;

/** Tags asked for per statement, as the ledger's. */
const LOOKUP_BATCH = 500;

/** One tag's mark: three times on one clock (the database's, or a process's own). */
export interface StaleMark {
  /** When the latest mark was made: an entry begun at or before it is stale. */
  readonly staleAt: number;
  /** When that mark's window ends: past it, such an entry is gone. */
  readonly staleExpiresAt: number;
  /** An earlier window that has ended: an entry begun at or before it is gone; 0 for none. */
  readonly goneBefore: number;
}

/** What a mark makes of an entry: served as it is, served while it refreshes, or not served. */
export type StaleVerdict = "fresh" | "stale" | "gone";

/** The window a profile's `expire` asks for, in milliseconds, capped. */
export function staleWindowMs(expireSeconds: number): number {
  return Math.min(expireSeconds * 1000, STALE_WINDOW_CAP_MS);
}

/**
 * A mark made at `at` with a window of `windowMs`, joined to the mark the tag
 * already has. The later mark moves the stale point on and sets the window's
 * end, longer or shorter, as Next.js's own handler does (it sets `expired`
 * to the mark's time plus its `expire` on every mark): an hourly `"max"`
 * keeps the window open rather than letting it end a week after the first
 * mark, with every entry not read since then gone at once. A mark stamped
 * before the row's stale point, by a clock that stepped back, leaves the end
 * as it is. A window that had ended before the mark keeps its entries gone
 * for good, which `goneBefore` holds, and the new window starts afresh.
 *
 * A `retried` mark is one refused earlier and recorded only now, so it is
 * not the latest mark whatever its time: it keeps or shortens an open
 * window's end, never lengthens one a newer mark set, and starts its own only
 * once that window has ended.
 *
 * The upsert in {@link createTagStaleMarks} applies this same rule in SQL; a
 * process applies it here to its own marks.
 */
export function mergeStaleMark(
  existing: StaleMark | undefined,
  at: number,
  windowMs: number,
  options?: { retried?: boolean }
): StaleMark {
  const staleExpiresAt = at + windowMs;
  if (existing === undefined) {
    return { staleAt: at, staleExpiresAt, goneBefore: 0 };
  }
  const ended = existing.staleExpiresAt <= at;
  const latest =
    at >= existing.staleAt ? staleExpiresAt : existing.staleExpiresAt;
  return {
    staleAt: Math.max(existing.staleAt, at),
    staleExpiresAt:
      options?.retried === true && !ended
        ? Math.min(existing.staleExpiresAt, staleExpiresAt)
        : latest,
    goneBefore: ended
      ? Math.max(existing.goneBefore, existing.staleAt)
      : existing.goneBefore,
  };
}

/**
 * A process's `own` mark, on its own clock, joined to the `shared` mark read
 * from the stale marks, on the database's: what the row holds once both are
 * in it. `offset` is a lower bound of how far the database's clock is ahead
 * of the process's. `writtenAt` is the database's time the own mark was
 * written at, where it landed as a first record rather than a retry.
 */
export function joinOwnMark(
  shared: StaleMark,
  own: StaleMark,
  offset: number,
  writtenAt: number | undefined
): StaleMark {
  // Joined by the merge rule, on the database's clock. A mark that landed
  // as a first record carries the database's time it was written at, so it
  // joins exactly where the database joined it, in either order. Otherwise
  // its time there is a lower bound: past the shared mark it is surely the
  // later and sets the end; before it, the order is not known, so it joins
  // as a retried mark does, keeping or shortening the end (fail closed).
  const at = writtenAt ?? own.staleAt + offset;
  const merged = mergeStaleMark(shared, at, own.staleExpiresAt - own.staleAt, {
    retried: writtenAt === undefined && at < shared.staleAt,
  });
  return {
    ...merged,
    goneBefore: Math.max(
      merged.goneBefore,
      own.goneBefore > 0 ? own.goneBefore + offset : 0
    ),
  };
}

/**
 * Before when `mark` has made entries gone, at `now`, on the mark's clock: an
 * entry begun at or before it is not served. Its ended windows, and the
 * latest mark's own once its window has ended; 0 for none. The one answer to
 * "what is gone" for a mark, which {@link staleVerdict} judges an entry by and
 * the handlers' `getExpiration` reports.
 */
export function markGoneBefore(mark: StaleMark, now: number): number {
  return Math.max(
    mark.goneBefore,
    now >= mark.staleExpiresAt ? mark.staleAt : 0
  );
}

/**
 * What `mark` makes of an entry begun at `begunAt`, at `now`, all on the
 * mark's clock. Gone when an ended window covers it; stale when the latest
 * mark came after it began and its window is still open, gone once that has
 * ended; fresh otherwise, as an entry filled after the mark (a refresh) is:
 * it is judged by the stale point, not by the window's end, so a refresh made
 * inside the window outlives it.
 *
 * `sameInstant` says whether a mark made in the millisecond an entry began
 * counts as after it: yes for a mark on another clock (the database's), which
 * has no order with this process's events; no for this process's own, which
 * `localNow` orders strictly.
 */
export function staleVerdict(
  mark: StaleMark,
  begunAt: number,
  now: number,
  sameInstant: boolean
): StaleVerdict {
  const after = (at: number) =>
    at > 0 && (sameInstant ? at >= begunAt : at > begunAt);
  if (after(markGoneBefore(mark, now))) return "gone";
  // Not gone: the latest mark's window is open, or did not reach the entry.
  return after(mark.staleAt) ? "stale" : "fresh";
}

/** The marks of the tags a lookup asked for. */
export interface TagStaleMarkLookup {
  /** The database's time when the rows were read; absent when none came back. */
  readonly now?: number;
  /** Each asked-for tag that has a mark, with it. */
  readonly marks: ReadonlyMap<string, StaleMark>;
}

/**
 * A stale mark written: the database's time it was written at, which is the
 * stale point the rows hold for it; `undefined` when no tag was given, so
 * nothing was written.
 */
export interface StaleMarkWritten {
  readonly at: number | undefined;
}

export interface TagStaleMarks {
  /**
   * Mark `tags` stale now, on the database's clock, with a window of
   * `windowMs` (capped at {@link STALE_WINDOW_CAP_MS}), joined to each tag's
   * mark by {@link mergeStaleMark}, as a `retried` mark when it is a retry of
   * a refused one. Resolves, once written, the database's time the mark was
   * written at (its stale point on the clock the shared rows use), or `false`,
   * writing nothing, while the table does not exist. Throws when the database
   * refuses the write, so the caller can keep the tags and retry.
   */
  record(
    tags: readonly string[],
    windowMs: number,
    options?: { retried?: boolean }
  ): Promise<StaleMarkWritten | false>;
  /** Each of `tags`'s mark, read by key, or `undefined` while there is no table. */
  marksOf(tags: readonly string[]): Promise<TagStaleMarkLookup | undefined>;
  /**
   * Remove rows marked more than `maxAgeMs` ago on the database's clock, at
   * most `maxBatches` batches and none once `clock()` reaches `deadline`;
   * returns how many.
   */
  prune(
    maxAgeMs: number,
    options?: { maxBatches?: number; deadline?: number; clock?: () => number }
  ): Promise<number>;
}

interface StaleMarkRow {
  tag: string;
  staleAt: number;
  staleExpiresAt: number;
  goneBefore: number;
  now: number;
}

/**
 * One store per adapter, made on first use, as the ledger is: it remembers
 * whether its table exists and that it warned, for every caller sharing it.
 */
const stores = new WeakMap<TagExpiryLedgerAdapter, TagStaleMarks>();

export function staleMarksFor(adapter: TagExpiryLedgerAdapter): TagStaleMarks {
  let store = stores.get(adapter);
  if (store === undefined) {
    store = createTagStaleMarks(adapter);
    stores.set(adapter, store);
  }
  return store;
}

/** The stale marks kept in `adapter`'s database. */
export function createTagStaleMarks(
  adapter: TagExpiryLedgerAdapter
): TagStaleMarks {
  const dialect = adapter.getCapabilities().dialect;
  const table = cacheTagStaleMarksTables(dialect).nextlyCacheTagStaleMarks;
  const now: SQL<number> = databaseNowMs(dialect);
  const db = () => adapter.getDrizzle<LedgerDb>();
  const present = tablePresence(
    adapter,
    CACHE_TAG_STALE_MARKS_TABLE,
    `the cache tag stale marks (${CACHE_TAG_STALE_MARKS_TABLE}) do not exist yet, so a revalidateTag profile such as "max" expires its tags at once rather than serving their entries stale while they refresh: run \`nextly migrate\``,
    // Through nextly's logger, read when the warning is issued.
    {
      warn: (message, context) =>
        getNextlyLogger().warn({
          kind: "cache-tag-stale-marks-missing",
          message,
          ...context,
        }),
    }
  );

  return {
    async record(tags, windowMs, options) {
      const unique = [...new Set(tags)];
      if (unique.length === 0) return { at: undefined };
      if (!(await present())) return false;
      // The database's time first, written as a value, as the ledger does: the
      // stale point and the window's end then differ by exactly the window,
      // where two readings of the clock in one statement need not.
      const [clock] = await db()
        .select<{ now: number; rows: number }>({ now, rows: count() })
        .from(table)
        .where(
          inArray(table.id, unique.slice(0, LOOKUP_BATCH).map(tagExpiryId))
        );
      const at = Number(clock?.now);
      const window = Math.min(windowMs, STALE_WINDOW_CAP_MS);
      if (!Number.isFinite(at) || !(window > 0)) {
        throw NextlyError.internal({
          logContext: {
            reason: Number.isFinite(at)
              ? "a stale mark needs a positive window"
              : "the database's clock could not be read",
            table: CACHE_TAG_STALE_MARKS_TABLE,
          },
        });
      }
      const insert = db()
        .insert(table)
        .values(
          unique.map(tag => ({
            id: tagExpiryId(tag),
            tag,
            staleAt: at,
            staleExpiresAt: at + window,
            goneBefore: 0,
          }))
        );
      // `mergeStaleMark` in one statement for every tag. MySQL applies its
      // assignments in order, each seeing the ones before it, so `gone_before`
      // and `stale_expires_at` are set before `stale_at` and read only columns
      // not yet changed: `gone_before` asks whether the window had ended by
      // the old `stale_expires_at`, and `stale_expires_at` whether the mark
      // comes at or after the old `stale_at`. Drizzle writes the assignments
      // in the table's column order, not this object's, so that order is the
      // MySQL table's (`schemas/cache-tag-stale-marks/mysql.ts` declares the
      // columns so).
      // A retried mark keeps or shortens an open window's end, and starts
      // its own once it has ended; any other sets it when it comes at or
      // after the row's stale point (`mergeStaleMark`). Whether the old
      // window has ended is asked of the database's clock in the statement,
      // not of the time read before it. PostgreSQL's `clock_timestamp()` is
      // read as each row updates, so a window that ended while the statement
      // waited on a lock stays ended; MySQL's `UTC_TIMESTAMP()` and SQLite's
      // `'now'` hold the statement's start, so there the boundary is when the
      // statement began. MySQL's per-row `SYSDATE()` is not used: it is in the
      // session's time zone, and a server started with `--sysdate-is-now`
      // makes it the statement's start anyway.
      const retried = options?.retried === true;
      if (dialect === "mysql") {
        const ended = sql`${table.staleExpiresAt} <= ${now}`;
        const later = sql`values(${table.staleAt}) >= ${table.staleAt}`;
        await insert.onDuplicateKeyUpdate({
          set: {
            goneBefore: sql`if(${ended}, greatest(${table.goneBefore}, ${table.staleAt}), ${table.goneBefore})`,
            staleExpiresAt: retried
              ? sql`if(${ended}, values(${table.staleExpiresAt}), least(${table.staleExpiresAt}, values(${table.staleExpiresAt})))`
              : sql`if(${later}, values(${table.staleExpiresAt}), ${table.staleExpiresAt})`,
            staleAt: sql`greatest(${table.staleAt}, values(${table.staleAt}))`,
          },
        });
      } else {
        // Every assignment reads the row as it was, on both. SQLite spells
        // the two-argument greatest and least `max` and `min`.
        const greatest = (a: SQL | SQLWrapper, b: SQL | SQLWrapper): SQL =>
          dialect === "sqlite"
            ? sql`max(${a}, ${b})`
            : sql`greatest(${a}, ${b})`;
        const least = (a: SQL | SQLWrapper, b: SQL | SQLWrapper): SQL =>
          dialect === "sqlite" ? sql`min(${a}, ${b})` : sql`least(${a}, ${b})`;
        const ended = sql`${table.staleExpiresAt} <= ${now}`;
        const later = sql`excluded.stale_at >= ${table.staleAt}`;
        await insert.onConflictDoUpdate({
          target: table.id,
          set: {
            goneBefore: sql`case when ${ended} then ${greatest(table.goneBefore, table.staleAt)} else ${table.goneBefore} end`,
            staleExpiresAt: retried
              ? sql`case when ${ended} then excluded.stale_expires_at else ${least(table.staleExpiresAt, sql`excluded.stale_expires_at`)} end`
              : sql`case when ${later} then excluded.stale_expires_at else ${table.staleExpiresAt} end`,
            staleAt: greatest(table.staleAt, sql`excluded.stale_at`),
          },
        });
      }
      // The time every row was written at: the caller orders its own mark
      // against the shared rows by it, on their clock.
      return { at };
    },

    async marksOf(tags) {
      const unique = [...new Set(tags)];
      if (unique.length === 0) return { marks: new Map() };
      if (!(await present())) return undefined;
      const marks = new Map<string, StaleMark>();
      let read: number | undefined;
      for (let i = 0; i < unique.length; i += LOOKUP_BATCH) {
        // By primary key, with the database's clock in the same statement.
        const rows = await db()
          .select<StaleMarkRow>({
            tag: table.tag,
            staleAt: table.staleAt,
            staleExpiresAt: table.staleExpiresAt,
            goneBefore: table.goneBefore,
            now,
          })
          .from(table)
          .where(
            inArray(
              table.id,
              unique.slice(i, i + LOOKUP_BATCH).map(tagExpiryId)
            )
          );
        for (const row of rows) {
          marks.set(row.tag, {
            staleAt: Number(row.staleAt),
            staleExpiresAt: Number(row.staleExpiresAt),
            goneBefore: Number(row.goneBefore),
          });
          read = Number(row.now);
        }
      }
      return { now: read, marks };
    },

    async prune(maxAgeMs, options) {
      if (!(await present())) return 0;
      // A row decides nothing once its stale point is older than the handlers
      // serve any entry: every entry it could mark began before that, and its
      // ended window (`gone_before`) is older still.
      const cutoff = sql<number>`${now} - ${maxAgeMs}`;
      const maxBatches = options?.maxBatches ?? PRUNE_MAX_BATCHES;
      const clock = options?.clock ?? Date.now;
      let removed = 0;
      for (let batch = 0; batch < maxBatches; batch += 1) {
        // Between batches, never inside one, as the ledger's prune.
        if (options?.deadline !== undefined && clock() >= options.deadline) {
          break;
        }
        // Found through the `stale_at` index, oldest first.
        const ids = (
          await db()
            .select<{ id: string }>({ id: table.id })
            .from(table)
            .where(lt(table.staleAt, cutoff))
            .orderBy(asc(table.staleAt))
            .limit(PRUNE_BATCH)
        ).map(row => row.id);
        if (ids.length === 0) break;
        // Asked again as each row goes: a tag marked again since it was found
        // must stay.
        const result = await db()
          .delete(table)
          .where(and(inArray(table.id, ids), lt(table.staleAt, cutoff)));
        removed += affectedRowCount(result, dialect);
        if (ids.length < PRUNE_BATCH) break;
      }
      return removed;
    },
  };
}
