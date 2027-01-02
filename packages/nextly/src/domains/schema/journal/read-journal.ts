// Plan C1 — read-side of the schema journal, now backed by
// `nextly_schema_events` (was `nextly_migration_journal`).
//
// Pure async function: takes a Drizzle db + dialect + cursor pagination
// args, returns { rows, hasMore }. Rows are ordered by `started_at`, then
// id, both newest first, and the cursor is the last row shown, by its time
// and id (see `startedBefore`); fetching `limit + 1` rows lets us compute
// `hasMore` cheaply without a second COUNT query.
//
// Only journal-equivalent events (dev_push / ui_save / db_sync) appear in
// the admin feed — file_apply / core_apply are migrate/upgrade events, not
// the dev-time apply journal the NotificationCenter shows.
//
// Powers `GET /api/schema/journal`, which the admin's Schema changes page reads.

import {
  and,
  desc,
  eq,
  inArray,
  lt,
  notExists,
  or,
  type Column,
  type SQLWrapper,
} from "drizzle-orm";

import { withoutQueryValues } from "../../../errors/failure-text";
import { NextlyError } from "../../../errors/nextly-error";
import { schemaEventsTables } from "../../../schemas/schema-events";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { SCHEMA_CHANGE_STALE_MS } from "../events/schema-problems";

import { readAppliedBy, type JournalAppliedBy } from "./applied-by";

export type Dialect = "postgresql" | "mysql" | "sqlite";

// API-shape scope (server returns this; admin types in
// `packages/admin/src/services/journalApi.ts` mirror it).
export type JournalScopeApi =
  | { kind: "collection"; slug: string }
  | { kind: "single"; slug: string }
  | { kind: "component"; slug: string }
  | { kind: "global"; slug?: string }
  | { kind: "fresh-push" };

export interface JournalRowApi {
  id: string;
  source: "ui" | "code";
  /**
   * Which of the three ways the change came: a Schema Builder save, a push
   * from code, or `nextly db:sync`. `source` folds the last two into "code".
   */
  event: JournalEvent;
  /** Who made the change, where a request did; null for code and db:sync. */
  appliedBy: JournalAppliedBy | null;
  /**
   * `interrupted`: still open past the bound System health reads a change as
   * running for (`SCHEMA_CHANGE_STALE_MS`), so it never ended.
   */
  status: "in_progress" | "interrupted" | "success" | "failed" | "aborted";
  scope: JournalScopeApi | null;
  summary: {
    added: number;
    removed: number;
    renamed: number;
    changed: number;
  } | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ReadJournalArgs {
  db: unknown;
  dialect: Dialect;
  // Caller-requested page size. Clamped to [1, 100] before use.
  limit: number;
  // Optional ISO 8601 cursor, the last row shown's time. Alone, it places
  // the page: only rows strictly older than it are returned, as older
  // callers expect. With `beforeId` it places the page only when that row
  // is gone; otherwise the row's own stored time does (see `startedBefore`).
  before?: string;
  // The id of the last row shown, sent with its time as `before`: the page
  // is then the rows after that row in (started_at, id) order, so the rows
  // sharing its millisecond are not skipped. Never without `before`.
  beforeId?: string;
  // When an open change is judged from; now, unless a test says.
  now?: Date;
}

export interface ReadJournalResult {
  rows: JournalRowApi[];
  hasMore: boolean;
}

const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

// Event types that make up the admin "schema journal" feed.
const JOURNAL_EVENT_TYPES = ["dev_push", "ui_save", "db_sync"] as const;

export type JournalEvent = (typeof JOURNAL_EVENT_TYPES)[number];

// A select is also a subquery another query can embed (`getSQL`).
interface DrizzleSelectChain extends SQLWrapper {
  from: (t: unknown) => DrizzleSelectChain;
  where: (clause: unknown) => DrizzleSelectChain;
  orderBy: (...clauses: unknown[]) => DrizzleSelectChain;
  limit: (n: number) => Promise<Array<Record<string, unknown>>>;
}

interface DrizzleDbLike {
  select: (fields?: Record<string, unknown>) => DrizzleSelectChain;
}

export async function readJournal(
  args: ReadJournalArgs
): Promise<ReadJournalResult> {
  const table = schemaEventsTables(args.dialect).nextlySchemaEvents;
  const limit = clamp(args.limit, MIN_LIMIT, MAX_LIMIT);
  const beforeDate = args.before ? new Date(args.before) : undefined;
  // An id without its time would read as no cursor and answer the first
  // page again, so a "Load more" loop built on it would never end.
  if (args.beforeId !== undefined && beforeDate === undefined) {
    throw NextlyError.validation({
      errors: [
        {
          path: "beforeId",
          code: "invalid_cursor",
          message: "beforeId must be sent with before",
        },
      ],
    });
  }

  // Drizzle's typed db is dialect-specific; accept a structural shape on the
  // caller's `db` arg to avoid leaking dialect types up.
  const db = args.db as DrizzleDbLike;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle column type is dialect-specific; structural match
  const eventTypeCol = (table as { eventType: any }).eventType;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle column type is dialect-specific; structural match
  const startedAtCol = (table as { startedAt: any }).startedAt;
  // Every dialect's id is a column; the helper below needs no more of it.
  const idCol = (table as { id: Column }).id;

  const journalOnly = inArray(eventTypeCol, [...JOURNAL_EVENT_TYPES]);
  const filter = beforeDate
    ? and(
        journalOnly,
        startedBefore({
          db,
          table,
          startedAtCol,
          idCol,
          beforeDate,
          beforeId: args.beforeId,
        })
      )
    : journalOnly;

  // Time, then id: rows sharing a time keep one order on every page, the
  // first included, so the cursor's (time, id) pair places the next page.
  const chain = db
    .select()
    .from(table)
    .where(filter)
    .orderBy(desc(startedAtCol), desc(idCol));

  // Fetch one extra row so we can compute hasMore without a COUNT.
  const raw = await chain.limit(limit + 1);
  const trimmed = raw.slice(0, limit);
  const hasMore = raw.length > limit;
  const now = args.now ?? new Date();
  return { rows: trimmed.map(row => mapRow(row, now)), hasMore };
}

/**
 * The rows after the cursor in (started_at, id) order, both newest first.
 *
 * The cursor's time is an ISO string, so it stops at the millisecond, while
 * PostgreSQL keeps microseconds: compared with it, the cursor row's own
 * neighbours in that millisecond would fall on the wrong side. So the time
 * compared is the cursor row's own `started_at`, read in the database by its
 * id, at the precision the database keeps. A row gone since the page was read
 * (pruned) leaves only the time, read as before: rows sharing its millisecond
 * can then be skipped, which is the most a time alone can place.
 */
function startedBefore(args: {
  db: DrizzleDbLike;
  table: unknown;
  startedAtCol: Column;
  idCol: Column;
  beforeDate: Date;
  beforeId: string | undefined;
}) {
  const { db, table, startedAtCol, idCol, beforeDate, beforeId } = args;
  if (beforeId === undefined) return lt(startedAtCol, beforeDate);

  const cursorRow = () =>
    db
      .select({ startedAt: startedAtCol })
      .from(table)
      .where(eq(idCol, beforeId));
  return or(
    lt(startedAtCol, cursorRow()),
    and(eq(startedAtCol, cursorRow()), lt(idCol, beforeId)),
    and(notExists(cursorRow()), lt(startedAtCol, beforeDate))
  );
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function mapRow(r: Record<string, unknown>, now: Date): JournalRowApi {
  const scopeKind = r.scopeKind as string | null | undefined;
  const scopeSlug = r.scopeSlug as string | null | undefined;
  let scope: JournalScopeApi | null = null;
  if (scopeKind === "global" || scopeKind === "core") {
    // `core` describes Nextly's own tables and names no user entity, so it has no scope of its own
    // to report and folds into the generic bucket.
    scope = scopeSlug
      ? { kind: "global", slug: scopeSlug }
      : { kind: "global" };
  } else if (
    (scopeKind === "collection" ||
      scopeKind === "single" ||
      // A field-group save records its own kind, so reporting it as global would discard the one
      // thing a caller filtering this feed by entity is asking for.
      scopeKind === STORAGE_FORMAT.schemaEventScope) &&
    typeof scopeSlug === "string"
  ) {
    scope =
      scopeKind === STORAGE_FORMAT.schemaEventScope
        ? { kind: "component", slug: scopeSlug }
        : { kind: scopeKind, slug: scopeSlug };
  }

  return {
    id: String(r.id),
    source: r.eventType === "ui_save" ? "ui" : "code",
    event: journalEvent(r.eventType),
    appliedBy: readAppliedBy(r.appliedBy),
    status: mapStatus(r.status as string, r.startedAt, now),
    scope,
    // The events table does not persist per-kind counts (only renames_applied);
    // the admin DTO summary is therefore always null. See Plan C1 scope notes.
    summary: null,
    startedAt: toIso(r.startedAt),
    endedAt: r.endedAt != null ? toIso(r.endedAt) : null,
    durationMs: (r.durationMs as number | null) ?? null,
    errorCode: (r.errorCode as string | null) ?? null,
    errorMessage:
      typeof r.errorMessage === "string"
        ? withoutQueryValues(r.errorMessage)
        : null,
  };
}

// The read filters on these three, so any other value cannot arrive; one that
// did would be read as a push from code, as `source` reads it.
function journalEvent(eventType: unknown): JournalEvent {
  return eventType === "ui_save" || eventType === "db_sync"
    ? eventType
    : "dev_push";
}

function mapStatus(
  status: string,
  startedAt: unknown,
  now: Date
): JournalRowApi["status"] {
  switch (status) {
    case "applied":
      return "success";
    case "failed":
      return "failed";
    case "in_progress":
      // Past the bound System health reads a change as running for, the
      // change was interrupted: so the page and the card say the same.
      return now.getTime() - new Date(toIso(startedAt)).getTime() >
        SCHEMA_CHANGE_STALE_MS
        ? "interrupted"
        : "in_progress";
    default:
      // rolled_back / superseded → "aborted" for the admin feed.
      return "aborted";
  }
}

function toIso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number") return new Date(v).toISOString();
  if (typeof v === "string") return new Date(v).toISOString();
  return String(v);
}
