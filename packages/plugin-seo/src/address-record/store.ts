/**
 * The address record's storage: the plugin's own tables `seo__addresses`
 * (who holds which address, and the lock rows a save takes) and `seo__notes`
 * (the catch-up's fingerprint and site types, the Proxy's note, the site's
 * standing, and the redirects a deploy's move still owes). This module is
 * the only one that reads or writes either table; every reader of the
 * record, in a save or outside one, comes through here.
 *
 * Written through `ctx.db`, so a claim is one statement rather than a whole
 * entry save: no version, content event, media scan or hook runs for a row
 * of bookkeeping. A save's own rows are written on the save's transaction,
 * through the `db` core binds to it.
 *
 * An earlier version kept the record in the collection `nx_seo_addresses`.
 * Its rows are moved here once, at start, before anything here answers
 * (`recordReady`): the record's answers would otherwise lose an address a
 * page holds there, and a second page could take it. The collection stays
 * declared, and is left as it was. During a deploy, a process still running
 * that version goes on writing it; its shape is kept with the move, so a
 * later start finds what was written since and brings the record up to date
 * from the pages themselves (`earlierWritesSince`).
 *
 * @module address-record/store
 */
import { AsyncResource } from "node:async_hooks";

import {
  NextlyError,
  type AddressHolder,
  type HeldAddress,
  type PluginContext,
  type PluginTransaction,
} from "@nextlyhq/plugin-sdk";
import {
  and,
  asc,
  eq,
  inArray,
  increment,
  like,
  or,
} from "@nextlyhq/plugin-sdk/db";
import { isUniqueViolation } from "@nextlyhq/plugin-sdk/schema";

import { addressClaims, addressNotes } from "../schema/tables";
import { SEO_ADMIN_SLUG } from "../settings/contract";

import { recordSlug, sha256, type RecordRow, type RowKind } from "./rows";

/** The database a read or write runs on: the pool, or one transaction. */
type Db = PluginTransaction;

/** A condition a read or write is narrowed by. */
type Condition = ReturnType<typeof eq>;

/** Every one of `conditions`. */
function allOf(first: Condition, ...rest: Condition[]): Condition {
  return and(first, ...rest) ?? first;
}

/** How a read inside a transaction locks the rows it reads. */
export type RowLock = "update" | "share" | "none";

/** How many rows one read or one insert takes. */
const PAGE = 200;

/** The cache part every page head built from the record is tagged with. */
export const ADDRESS_RECORD_CACHE_PART = "address-record";

/**
 * The event announced once a change to who holds an address commits: what
 * expires the page heads tagged with {@link ADDRESS_RECORD_CACHE_PART}.
 * Never for a save that was undone, since the event waits for its commit.
 */
export const ADDRESS_RECORD_CHANGED: string = `${SEO_ADMIN_SLUG}.address-record-changed`;

/** Announce that who holds an address changed, never failing the caller. */
export function announceRecordChanged(ctx: PluginContext): void {
  try {
    ctx.events.emit(ADDRESS_RECORD_CHANGED, {});
  } catch (error) {
    ctx.logger.warn("The SEO plugin could not announce a changed record", {
      error,
    });
  }
}

/** A stored claim row read back, every column checked rather than trusted. */
function claimRowOf(row: Record<string, unknown>): RecordRow {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const kind: RowKind =
    row.kind === "address" || row.kind === "range" ? row.kind : "lock";
  const locale = text(row.locale);
  const path = text(row.path);
  const collection = text(row.holderCollection);
  const id = text(row.holderId);
  const label = text(row.holderLabel);
  return {
    id: String(row.id),
    claimKey: text(row.claimKey) ?? "",
    kind,
    address:
      kind === "lock" || locale === null || path === null
        ? null
        : { locale, path, ...(kind === "range" ? { range: true } : {}) },
    holder:
      collection === null || id === null
        ? null
        : { collection, id, ...(label ? { label } : {}) },
  };
}

/** The rows `where` selects, read `lock` on `db`, in claim key order. */
async function claimsWhere(
  db: Db,
  where: Condition,
  lock: RowLock = "none"
): Promise<RecordRow[]> {
  const columns = db.table(addressClaims);
  const found: RecordRow[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const query = db
      .select(addressClaims)
      .where(where)
      .orderBy(asc(columns.claimKey))
      .limit(PAGE)
      .offset(offset);
    const rows = await (lock === "none" ? query : query.lock(lock)).all();
    found.push(
      ...rows.map(row => claimRowOf(row as unknown as Record<string, unknown>))
    );
    if (rows.length < PAGE) return found;
  }
}

const HELD_KINDS = ["address", "range"];

/** The rows stored under `keys`, read `lock` on `db`. */
export async function rowsByKeys(
  db: Db,
  keys: readonly string[],
  lock: RowLock = "none"
): Promise<RecordRow[]> {
  if (keys.length === 0) return [];
  return claimsWhere(
    db,
    inArray(db.table(addressClaims).claimKey, [...keys]),
    lock
  );
}

/** The addresses and ranges `holder` keeps, read `lock` on `db`. */
export function rowsOfHolder(
  db: Db,
  holder: AddressHolder,
  lock: RowLock = "none"
): Promise<RecordRow[]> {
  const columns = db.table(addressClaims);
  return claimsWhere(
    db,
    allOf(
      eq(columns.holderCollection, holder.collection),
      eq(columns.holderId, holder.id),
      inArray(columns.kind, HELD_KINDS)
    ),
    lock
  );
}

/**
 * Candidates for the addresses and ranges below `base` in `locale`: every
 * row whose path starts with it, and possibly more. Each character of `base`
 * a pattern could read differently is matched by any one character instead,
 * on every dialect: `like` reads `_` and `%` as wildcards, and a `\` as an
 * escape on PostgreSQL and MySQL. So no row below `base` is ever missed, and
 * the caller keeps those truly below by the path itself.
 */
export function rowsUnder(
  db: Db,
  locale: string,
  base: string,
  lock: RowLock = "none"
): Promise<RecordRow[]> {
  const columns = db.table(addressClaims);
  const pattern = `${base.replace(/[\\%_]/g, "_")}%`;
  return claimsWhere(
    db,
    allOf(
      eq(columns.locale, locale),
      inArray(columns.kind, HELD_KINDS),
      like(columns.path, pattern)
    ),
    lock
  );
}

/**
 * Insert `values` into `table` on `db`, answering false where its unique
 * key refuses it: another transaction made the row first. On PostgreSQL a
 * refused statement ends the transaction it ran in, so there the insert runs
 * under a savepoint of `db`'s transaction, which `ctx.db.transaction` joins
 * from inside it; MySQL and SQLite keep a transaction usable after one.
 */
async function insertUnlessTaken<
  T extends typeof addressClaims | typeof addressNotes,
>(
  ctx: PluginContext,
  db: Db,
  table: T,
  values: Parameters<Db["insert"]>[1] & Record<string, unknown>
): Promise<boolean> {
  try {
    if (ctx.dialect === "postgresql") {
      await ctx.db.transaction(inner => inner.insert(table, values as never));
    } else {
      await db.insert(table, values as never);
    }
    return true;
  } catch (error) {
    if (!isUniqueViolation(ctx.dialect, error)) throw error;
    return false;
  }
}

/**
 * Hold the lock row `key` until `db`'s transaction ends: one update adding
 * to `taken`, which takes the row's lock and reads the latest row. Where the
 * row is not there yet it is made with `fields`; a save making it at the
 * same moment waits on the key's index, and the loser takes the winner's.
 */
export async function takeLock(
  ctx: PluginContext,
  db: Db,
  key: string,
  fields: { locale: string; path: string }
): Promise<void> {
  const byKey = eq(db.table(addressClaims).claimKey, key);
  const take = () =>
    db.update(addressClaims, { taken: increment(1) }).where(byKey);
  if ((await take()) > 0) return;
  const made = await insertUnlessTaken(ctx, db, addressClaims, {
    claimKey: key,
    kind: "lock",
    locale: fields.locale,
    path: fields.path,
  });
  if (made) return;
  if ((await take()) === 0) {
    throw NextlyError.internal({
      logContext: { reason: "address-lock-vanished", ...fields },
    });
  }
}

/** Delete the claim rows `ids` on `db`. */
export async function deleteRows(
  db: Db,
  ids: readonly string[]
): Promise<void> {
  const columns = db.table(addressClaims);
  for (let at = 0; at < ids.length; at += PAGE) {
    await db
      .delete(addressClaims)
      .where(inArray(columns.id, ids.slice(at, at + PAGE)));
  }
}

/**
 * Claim `held` for `holder` under `key` on `db`; false where the key is
 * another's already. On PostgreSQL the refusal ends the transaction, so the
 * caller fails the save at once.
 */
export async function insertClaim(
  ctx: PluginContext,
  db: Db,
  key: string,
  held: HeldAddress,
  holder: AddressHolder
): Promise<boolean> {
  try {
    await db.insert(addressClaims, {
      claimKey: key,
      kind: held.range === true ? "range" : "address",
      locale: held.locale,
      path: held.path,
      holderCollection: holder.collection,
      holderId: holder.id,
      holderLabel: holder.label ?? null,
    });
    return true;
  } catch (error) {
    if (!isUniqueViolation(ctx.dialect, error)) throw error;
    return false;
  }
}

/**
 * Let go of every address a deleted collection's entries held, on the
 * delete's own transaction: one statement. Answers how many went.
 */
export function releaseCollection(db: Db, collection: string): Promise<number> {
  const columns = db.table(addressClaims);
  return db
    .delete(addressClaims)
    .where(
      allOf(
        eq(columns.holderCollection, collection),
        inArray(columns.kind, HELD_KINDS)
      )
    );
}

/**
 * Run `work` with `ctx.db` on the transaction the calling flow is in, as a
 * savepoint of it: a caller handed only a collection transaction reads and
 * writes the record on it this way. Outside one, on a transaction of its own.
 */
export function onFlowTransaction<T>(
  ctx: PluginContext,
  work: (db: Db) => Promise<T>
): Promise<T> {
  return ctx.db.transaction(work);
}

// Reads outside a save: each waits for the earlier record to have moved.

/** Who holds each of `keys`, by key, read once the record has moved. */
export async function holdersByKey(
  ctx: PluginContext,
  keys: readonly string[]
): Promise<Map<string, AddressHolder>> {
  await recordReady(ctx);
  const held = new Map<string, AddressHolder>();
  for (let at = 0; at < keys.length; at += PAGE) {
    for (const row of await rowsByKeys(ctx.db, keys.slice(at, at + PAGE))) {
      if (row.holder !== null) held.set(row.claimKey, row.holder);
    }
  }
  return held;
}

/** The rows stored under `keys`, on `db` where given, read once moved. */
export async function rowsAt(
  ctx: PluginContext,
  keys: readonly string[],
  db?: Db
): Promise<RecordRow[]> {
  await recordReady(ctx);
  return rowsByKeys(db ?? ctx.db, keys);
}

/**
 * The exact addresses the pages `holders` hold, in every language: one read
 * for a whole batch of pages, of one type or of several, such as a run of
 * Singles, which each hold one page of a type of their own. A read naming
 * several types asks for every pairing of their types and ids, and keeps
 * only the rows of the pages asked for.
 */
export async function addressesOf(
  ctx: PluginContext,
  holders: readonly AddressHolder[]
): Promise<RecordRow[]> {
  if (holders.length === 0) return [];
  await recordReady(ctx);
  const columns = ctx.db.table(addressClaims);
  const found: RecordRow[] = [];
  for (let at = 0; at < holders.length; at += PAGE) {
    const asked = holders.slice(at, at + PAGE);
    const wanted = new Set(asked.map(heldPageKey));
    const collections = [...new Set(asked.map(holder => holder.collection))];
    const [only] = collections;
    const rows = await claimsWhere(
      ctx.db,
      allOf(
        eq(columns.kind, "address"),
        only !== undefined && collections.length === 1
          ? eq(columns.holderCollection, only)
          : inArray(columns.holderCollection, collections),
        inArray(columns.holderId, [...new Set(asked.map(holder => holder.id))])
      )
    );
    found.push(
      ...rows.filter(
        row => row.holder !== null && wanted.has(heldPageKey(row.holder))
      )
    );
  }
  return found;
}

/** The key a page is told apart by among pages of several types. */
const heldPageKey = (holder: AddressHolder): string =>
  `${holder.collection}|${holder.id}`;

/** The claim key of every row a holder of `collection` keeps. */
export async function keysHeldBy(
  ctx: PluginContext,
  collection: string
): Promise<Set<string>> {
  await recordReady(ctx);
  const columns = ctx.db.table(addressClaims);
  const rows = await claimsWhere(
    ctx.db,
    eq(columns.holderCollection, collection)
  );
  return new Set(rows.map(row => row.claimKey));
}

/**
 * The addresses and ranges the record holds, in claim key order: every one,
 * or the `page` of them where given.
 */
export async function heldRows(
  ctx: PluginContext,
  kinds: readonly RowKind[] = ["address", "range"],
  page?: { limit: number; offset: number }
): Promise<RecordRow[]> {
  await recordReady(ctx);
  const columns = ctx.db.table(addressClaims);
  if (page === undefined) {
    return claimsWhere(ctx.db, inArray(columns.kind, [...kinds]));
  }
  const rows = await ctx.db
    .select(addressClaims)
    .where(inArray(columns.kind, [...kinds]))
    .orderBy(asc(columns.claimKey))
    .limit(page.limit)
    .offset(page.offset)
    .all();
  return rows.map(row => claimRowOf(row as unknown as Record<string, unknown>));
}

// Notes.

/** A stored note: its key, kind and value. */
export interface StoredNote {
  key: string;
  kind: string;
  value: string | null;
}

function noteOf(row: Record<string, unknown>): StoredNote {
  return {
    key: typeof row.noteKey === "string" ? row.noteKey : "",
    kind: typeof row.kind === "string" ? row.kind : "",
    value: typeof row.value === "string" ? row.value : null,
  };
}

/** The key of the note `name`. */
export function noteKey(name: string): string {
  return sha256(`meta:${name}`);
}

/**
 * The notes stored under `keys`, and, where `withPending`, whether any
 * pending move is noted: one read. At most `keys.length` notes are meta
 * notes, so a read of one more holds a pending note whenever one exists.
 */
export async function readNotes(
  ctx: PluginContext,
  keys: readonly string[],
  withPending = false
): Promise<{ notes: Map<string, string | null>; pending: boolean }> {
  await recordReady(ctx);
  return notesOn(ctx.db, keys, withPending);
}

async function notesOn(
  db: Db,
  keys: readonly string[],
  withPending: boolean,
  lock: RowLock = "none"
): Promise<{ notes: Map<string, string | null>; pending: boolean }> {
  const columns = db.table(addressNotes);
  const byKey = inArray(columns.noteKey, [...keys]);
  const query = db
    .select(addressNotes)
    .where(
      withPending ? (or(byKey, eq(columns.kind, "pending")) ?? byKey) : byKey
    )
    .limit(keys.length + (withPending ? 1 : 0));
  const rows = (await (lock === "none" ? query : query.lock(lock)).all()).map(
    row => noteOf(row as unknown as Record<string, unknown>)
  );
  const notes = new Map<string, string | null>();
  let pending = false;
  for (const row of rows) {
    if (row.kind === "pending") pending = true;
    else notes.set(row.key, row.value);
  }
  return { notes, pending };
}

/**
 * Keep `value` under the note `key`: one update where the note is there, an
 * insert where it is not, and the update again where another process made it
 * at the same moment. A caller that has just read the note `absent` starts
 * with the insert. A note made here is of `kind`, `meta` unless given: a
 * list kept one note an item names its own kind, to be read back by it
 * ({@link notesOfKind}).
 */
export async function putNote(
  ctx: PluginContext,
  key: string,
  value: string,
  { absent = false, kind = "meta" }: { absent?: boolean; kind?: string } = {}
): Promise<void> {
  await recordReady(ctx);
  const byKey = eq(ctx.db.table(addressNotes).noteKey, key);
  const write = () => ctx.db.update(addressNotes, { value }).where(byKey);
  if (!absent && (await write()) > 0) return;
  const made = await insertUnlessTaken(ctx, ctx.db, addressNotes, {
    noteKey: key,
    kind,
    value,
  });
  if (!made) await write();
}

/**
 * Keep each of `entries` under its key, together: each note is made first
 * where it is missing (with no value), then every one is written on one
 * transaction, in the order given. Two writers at once each update the same
 * rows in the same order, so the second waits for the first to commit, and
 * the notes are left holding one writer's values, never a mix of both.
 */
export async function putNotesTogether(
  ctx: PluginContext,
  entries: readonly { key: string; value: string }[]
): Promise<void> {
  await recordReady(ctx);
  const { notes } = await notesOn(
    ctx.db,
    entries.map(entry => entry.key),
    false
  );
  for (const { key } of entries) {
    if (!notes.has(key)) {
      await insertUnlessTaken(ctx, ctx.db, addressNotes, {
        noteKey: key,
        kind: "meta",
        value: null,
      });
    }
  }
  await ctx.db.transaction(async db => {
    for (const { key, value } of entries) {
      await db
        .update(addressNotes, { value })
        .where(eq(db.table(addressNotes).noteKey, key));
    }
  });
}

/**
 * Keep `value` under the note `key` where none is kept yet; answers the
 * value kept, this one or the one another process kept first.
 */
export async function addNoteOnce(
  ctx: PluginContext,
  key: string,
  value: string
): Promise<string | null> {
  await recordReady(ctx);
  if (
    await insertUnlessTaken(ctx, ctx.db, addressNotes, {
      noteKey: key,
      kind: "meta",
      value,
    })
  ) {
    return value;
  }
  return (await notesOn(ctx.db, [key], false)).notes.get(key) ?? null;
}

/** Note `values` under their keys as `pending`, on `db`, skipping kept ones. */
export async function notePending(
  ctx: PluginContext,
  db: Db,
  values: readonly { key: string; value: string }[]
): Promise<void> {
  for (const { key, value } of values) {
    await insertUnlessTaken(ctx, db, addressNotes, {
      noteKey: key,
      kind: "pending",
      value,
    });
  }
}

/** Every pending note, in key order. */
export async function pendingNotes(ctx: PluginContext): Promise<StoredNote[]> {
  await recordReady(ctx);
  const columns = ctx.db.table(addressNotes);
  const found: StoredNote[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await ctx.db
      .select(addressNotes)
      .where(eq(columns.kind, "pending"))
      .orderBy(asc(columns.noteKey))
      .limit(PAGE)
      .offset(offset)
      .all();
    found.push(
      ...rows.map(row => noteOf(row as unknown as Record<string, unknown>))
    );
    if (rows.length < PAGE) return found;
  }
}

/**
 * Every note of `kind`, in key order, read a page at a time: a list kept one
 * note an item, so that writers of different items never rewrite one shared
 * note. Read whole, since the keys say nothing of which items are newest.
 */
export async function notesOfKind(
  ctx: PluginContext,
  kind: string
): Promise<StoredNote[]> {
  await recordReady(ctx);
  const columns = ctx.db.table(addressNotes);
  const found: StoredNote[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await ctx.db
      .select(addressNotes)
      .where(eq(columns.kind, kind))
      .orderBy(asc(columns.noteKey))
      .limit(PAGE)
      .offset(offset)
      .all();
    found.push(
      ...rows.map(row => noteOf(row as unknown as Record<string, unknown>))
    );
    if (rows.length < PAGE) return found;
  }
}

/** Forget the notes `keys`. */
export async function forgetNotes(
  ctx: PluginContext,
  keys: readonly string[]
): Promise<void> {
  if (keys.length === 0) return;
  await recordReady(ctx);
  const columns = ctx.db.table(addressNotes);
  for (let at = 0; at < keys.length; at += PAGE) {
    await ctx.db
      .delete(addressNotes)
      .where(inArray(columns.noteKey, keys.slice(at, at + PAGE)));
  }
}

// The move of an earlier version's record.

/** The note saying the earlier collection's rows have moved here. */
const MOVED_KEY = noteKey("record-moved");

/**
 * The note saying the record has taken in every write the earlier collection
 * showed: kept by the move, in its transaction, and again each time a start
 * brings the record up to date with what a process still running the earlier
 * version wrote there since. Its value is the collection's shape, and when it
 * was read ({@link EarlierShape}). The release that stops declaring the
 * collection reads it as the record's drained marker.
 */
const DRAINED_KEY = noteKey("record-drained");

/** What the earlier collection's rows are, as this module moves them. */
interface EarlierRow {
  /** The row's id in the collection, which names it however it is keyed. */
  id: string;
  claimKey: string;
  kind: string;
  locale: string;
  path: string;
  holderCollection: string | null;
  holderId: string | null;
  holderLabel: string | null;
}

function earlierRowOf(row: Record<string, unknown>): EarlierRow | undefined {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const claimKey = text(row.claimKey);
  const kind = text(row.kind);
  if (claimKey === null || claimKey === "" || kind === null) return undefined;
  return {
    id: String(row.id),
    claimKey,
    kind,
    locale: text(row.locale) ?? "",
    path: text(row.path) ?? "",
    holderCollection: text(row.holderCollection),
    holderId: text(row.holderId),
    holderLabel: text(row.holderLabel),
  };
}

/** A row's time as ISO text, however the driver handed it over. */
function timeOf(value: unknown): string | null {
  const time =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : undefined;
  return time === undefined || Number.isNaN(time.getTime())
    ? null
    : time.toISOString();
}

/**
 * The earlier collection's shape: how many rows it keeps, lock rows
 * included, and when the newest was last written, by the clock of the
 * process that wrote it. The earlier version changes what the record says
 * only by making and deleting rows, and takes its page's lock row, an update
 * that writes the row's time, on every save of a page with an address: so a
 * save there after the shape was read changes the count or the newest time,
 * on the conditions {@link SETTLE_MS} states.
 */
export interface EarlierShape {
  rows: number;
  newest: string | null;
  /**
   * When the shape was read, by this process's clock, taken just before the
   * read: what it says holds from then, however long the work it starts
   * takes.
   */
  observedAt: string;
}

/** The token of a collection transaction, as the collection reads take it. */
type CollectionTransaction = Parameters<
  PluginContext["services"]["ownCollections"]["listEntriesInTransaction"]
>[0];

/**
 * The earlier collection's shape, in one read of its newest row and one of
 * its count: on the transaction `transaction` where given, with no row lock,
 * as the move reads it; on the pool otherwise.
 */
async function readEarlierShape(
  ctx: PluginContext,
  transaction?: CollectionTransaction
): Promise<EarlierShape> {
  const observedAt = new Date().toISOString();
  const options = {
    pagination: { limit: 1, page: 1 },
    sort: { field: "updatedAt", direction: "desc" as const },
    select: { updatedAt: true },
    depth: 0,
  };
  const own = ctx.services.ownCollections;
  const { data, pagination } =
    transaction === undefined
      ? await own.listEntries(recordSlug(ctx), options)
      : await own.listEntriesInTransaction(
          transaction,
          recordSlug(ctx),
          options,
          { lock: "none" }
        );
  const [row] = data as Record<string, unknown>[];
  return { rows: pagination.total, newest: timeOf(row?.updatedAt), observedAt };
}

/** The shape the drained note keeps, or undefined where it keeps none. */
function keptShapeOf(
  value: string | null | undefined
): EarlierShape | undefined {
  const parsed = value === null || value === undefined ? null : safeJson(value);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { rows, newest, observedAt } = parsed as Record<string, unknown>;
  if (typeof rows !== "number" || typeof observedAt !== "string") {
    return undefined;
  }
  return {
    rows,
    newest: typeof newest === "string" ? newest : null,
    observedAt,
  };
}

/**
 * How far from the newest write a shape must have been read for a later
 * write to be sure to change it. A write the shape did not see can carry a
 * time no later than the newest it did: a time kept to the second (SQLite,
 * MySQL's `datetime`) puts a write made a moment after the read in the same
 * second; a process whose clock is behind stamps its writes earlier; and a
 * save stamped before the read can commit after it. Each is far shorter
 * than this on servers whose clocks are kept in step, and a save holds its
 * transaction for seconds, not minutes. A shape read within it of the newest
 * write is read again by a full catch-up at the next start, until one is
 * read past it.
 */
const SETTLE_MS = 10 * 60 * 1000;

/**
 * Whether `now` is the shape `kept` was, read far enough from the newest
 * write that any later write would have changed it. The time apart is taken
 * either way, so a newest time far in the future, read back in another
 * zone, cannot keep it from ever settling.
 */
function settled(
  kept: EarlierShape,
  now: EarlierShape,
  settleMs: number
): boolean {
  if (kept.rows !== now.rows || kept.newest !== now.newest) return false;
  if (kept.newest === null) return true;
  const apart = Math.abs(Date.parse(kept.observedAt) - Date.parse(kept.newest));
  return Number.isNaN(apart) || apart >= settleMs;
}

/**
 * The keys of the notes {@link earlierWritesSince} judges by, for a caller
 * reading its own notes to read them in the same statement.
 */
export const EARLIER_NOTE_KEYS: readonly string[] = [MOVED_KEY, DRAINED_KEY];

/**
 * Whether anything may have written the earlier collection since the record
 * last took it in, judged by its shape against the one the drained note
 * keeps (`notes` holds the notes read under {@link EARLIER_NOTE_KEYS}):
 * answers the shape now, to keep once the writes are taken in, or undefined
 * where there are none, or where the move has yet to run. One read of the
 * collection's newest row and one of its count.
 *
 * Nothing in this version writes that collection. A process still running
 * the earlier version during a deploy does, and nothing here would read it
 * again after the move: the record would go on missing every page that
 * process saved. What the record should say is worked out again from the
 * pages themselves by a full catch-up, so the caller runs one. A move made
 * before the shape was kept leaves it unknown, which is taken as writes.
 */
export async function earlierWritesSince(
  ctx: PluginContext,
  notes: ReadonlyMap<string, string | null>,
  settleMs: number = SETTLE_MS
): Promise<EarlierShape | undefined> {
  if (notes.get(MOVED_KEY) !== "moved") return undefined;
  const kept = keptShapeOf(notes.get(DRAINED_KEY));
  const shape = await readEarlierShape(ctx);
  if (kept !== undefined && settled(kept, shape, settleMs)) return undefined;
  return shape;
}

/** The key of the note saying the earlier pending row `id` was taken over. */
function takenKey(id: string): string {
  return noteKey(`earlier-pending-taken:${id}`);
}

/**
 * Of `rows`, the earlier collection's pending moves, those not yet taken
 * over here. Each row is judged by its own id, against a note kept when it
 * was taken, and never by its time: a row noted by a process whose clock is
 * behind, or committed after a read it was stamped before, is taken all the
 * same.
 */
async function untakenPending(
  db: Db,
  rows: readonly EarlierRow[]
): Promise<EarlierRow[]> {
  const untaken: EarlierRow[] = [];
  for (let at = 0; at < rows.length; at += PAGE) {
    const page = rows.slice(at, at + PAGE);
    const { notes } = await notesOn(
      db,
      page.map(row => takenKey(row.id)),
      false
    );
    untaken.push(...page.filter(row => !notes.has(takenKey(row.id))));
  }
  return untaken;
}

/**
 * Take over the pending moves the earlier collection keeps that are not yet
 * taken over: a deploy's move a process running the earlier version noted
 * there is owed its redirect here. Each is noted here as pending, unless one
 * is already noted under its key, and then marked taken, so it is taken once
 * however often the collection is read; one taken before the marks were kept
 * finds its redirect made and makes none. Answers how many were noted.
 */
export async function takeEarlierPending(ctx: PluginContext): Promise<number> {
  await recordReady(ctx);
  const rows = await readEarlier(ctx, ["pending"]);
  let taken = 0;
  for (const row of await untakenPending(ctx.db, rows)) {
    const made = await insertUnlessTaken(ctx, ctx.db, addressNotes, {
      noteKey: row.claimKey,
      kind: "pending",
      value: noteValueOf(row),
    });
    // After the pending note: a start stopped between the two notes the
    // move again, under its key, and marks it then.
    await insertUnlessTaken(ctx, ctx.db, addressNotes, {
      noteKey: takenKey(row.id),
      kind: "meta",
      value: row.claimKey,
    });
    if (made) taken += 1;
  }
  return taken;
}

/** Keep `shape` as the earlier collection's shape the record has taken in. */
export async function keepEarlierShape(
  ctx: PluginContext,
  shape: EarlierShape
): Promise<void> {
  await putNote(ctx, DRAINED_KEY, JSON.stringify(shape));
}

/**
 * Move the rows an earlier version kept in the record's collection here,
 * once: the held addresses and ranges to `seo__addresses`, and the notes and
 * pending moves to `seo__notes`. Lock rows are left: each is made again the
 * first time a save takes it. Answers how many rows moved.
 *
 * The copy, the drained note keeping the collection's shape, the marks that
 * its pending moves are taken, and the note that the move is done commit
 * together, under the move note's lock, so two processes starting at once
 * move the rows once: the second waits, then finds the note. The collection
 * is read on the move's transaction after that lock, its shape before its
 * rows, so a write between the two reads shows as a change in the shape. Its
 * rows are left in place rather than deleted, and an address let go of here
 * is never brought back from there; what a process still running the earlier
 * version writes there afterwards is taken in by a catch-up
 * (`earlierWritesSince`).
 */
export async function moveEarlierRecord(ctx: PluginContext): Promise<number> {
  if (await moveDone(ctx.db, "none")) return 0;
  // Two starts moving at once can deadlock on MySQL, where one is rolled
  // back: it then finds the other's move done, or tries again.
  for (let attempt = 1; ; attempt++) {
    try {
      return await copyEarlier(ctx);
    } catch (error) {
      if (await moveDone(ctx.db, "none")) return 0;
      if (attempt >= MOVE_ATTEMPTS) throw error;
    }
  }
}

/** Whether the note on `db` says the earlier record has moved. */
async function moveDone(db: Db, lock: RowLock): Promise<boolean> {
  const { notes } = await notesOn(db, [MOVED_KEY], false, lock);
  return notes.get(MOVED_KEY) === "moved";
}

/**
 * Every row the earlier collection keeps of `kinds`, in claim key order: on
 * `transaction` where given, with no row lock, so the read waits for no
 * process still writing the collection; on the pool otherwise.
 */
async function readEarlier(
  ctx: PluginContext,
  kinds: readonly string[],
  transaction?: CollectionTransaction
): Promise<EarlierRow[]> {
  const earlier: EarlierRow[] = [];
  const slug = recordSlug(ctx);
  const own = ctx.services.ownCollections;
  for (let page = 1; ; page++) {
    const options = {
      where: { kind: { in: [...kinds] } },
      pagination: { limit: PAGE, page },
      sort: { field: "claimKey", direction: "asc" as const },
      depth: 0,
    };
    const { data } =
      transaction === undefined
        ? await own.listEntries(slug, options)
        : await own.listEntriesInTransaction(transaction, slug, options, {
            lock: "none",
          });
    for (const row of data as Record<string, unknown>[]) {
      const each = earlierRowOf(row);
      if (each !== undefined) earlier.push(each);
    }
    if ((data as unknown[]).length < PAGE) return earlier;
  }
}

/** How many times a start tries the move before it fails. */
const MOVE_ATTEMPTS = 3;

/**
 * Copy the earlier collection's rows into the record's tables and note the
 * move done, on one transaction, under the note's lock; nothing where
 * another start has.
 */
function copyEarlier(ctx: PluginContext): Promise<number> {
  return ctx.services.collections.withTransaction(transaction =>
    // Joins `transaction`: the collection's reads and the record's writes
    // commit or roll back as one.
    ctx.db.transaction(async db => {
      const notesColumns = db.table(addressNotes);
      const byKey = eq(notesColumns.noteKey, MOVED_KEY);
      // The note is made first, and taken where another start made it: on
      // MySQL an update finding no row locks the gap where it would be, and
      // two starts each holding that gap deadlock on their inserts. A start
      // that finds the note made waits for the one making it to end.
      const made = await insertUnlessTaken(ctx, db, addressNotes, {
        noteKey: MOVED_KEY,
        kind: "meta",
        value: "moving",
      });
      if (!made) {
        await db.update(addressNotes, { taken: increment(1) }).where(byKey);
        if (await moveDone(db, "update")) return 0;
      }
      // The shape first: a row written between this read and the next is
      // then copied and also changes the shape, and is taken in again by a
      // catch-up rather than missed. On MySQL both answer from the snapshot
      // the first takes, so they agree.
      const shape = await readEarlierShape(ctx, transaction);
      const earlier = await readEarlier(
        ctx,
        ["address", "range", "meta", "pending"],
        transaction
      );
      const claims = earlier.filter(
        row => row.kind === "address" || row.kind === "range"
      );
      const notes = earlier.filter(
        row => row.kind === "meta" || row.kind === "pending"
      );
      for (let at = 0; at < claims.length; at += PAGE) {
        await db.insert(
          addressClaims,
          claims.slice(at, at + PAGE).map(row => ({
            claimKey: row.claimKey,
            kind: row.kind,
            locale: row.locale,
            path: row.path,
            holderCollection: row.holderCollection,
            holderId: row.holderId,
            holderLabel: row.holderLabel,
          }))
        );
      }
      // Each pending move with the mark that it is taken, so a catch-up
      // taking over later ones never takes it again.
      const rows = [
        ...notes.map(row => ({
          noteKey: row.claimKey,
          kind: row.kind,
          value: noteValueOf(row),
        })),
        ...notes
          .filter(row => row.kind === "pending")
          .map(row => ({
            noteKey: takenKey(row.id),
            kind: "meta",
            value: row.claimKey,
          })),
      ];
      for (let at = 0; at < rows.length; at += PAGE) {
        await db.insert(addressNotes, rows.slice(at, at + PAGE));
      }
      // Made again rather than updated: a note left from a move before this
      // one (on a database moved again from an older copy) is replaced.
      await db
        .delete(addressNotes)
        .where(eq(notesColumns.noteKey, DRAINED_KEY));
      await db.insert(addressNotes, {
        noteKey: DRAINED_KEY,
        kind: "meta",
        value: JSON.stringify(shape),
      });
      await db.update(addressNotes, { value: "moved" }).where(byKey);
      return claims.length + notes.length;
    })
  );
}

/**
 * What an earlier note row keeps, as the notes table keeps it: a pending
 * move's page and address as JSON (the collection kept the page in its own
 * columns), and any other note's value as it was.
 */
function noteValueOf(row: EarlierRow): string {
  if (row.kind !== "pending") return row.path;
  return JSON.stringify({
    holder: { collection: row.holderCollection, id: row.holderId },
    address: safeJson(row.path),
  });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Each context's move, kept beside the context so every copy of this module shares it. */
const moves = globalThis as unknown as {
  __nextly_seoAddressRecordMoves?: WeakMap<
    PluginContext,
    { started?: Promise<void>; outside: AsyncResource }
  >;
};

function moveOf(ctx: PluginContext) {
  moves.__nextly_seoAddressRecordMoves ??= new WeakMap();
  let move = moves.__nextly_seoAddressRecordMoves.get(ctx);
  if (move === undefined) {
    move = { outside: new AsyncResource("nextly-seo-address-record-move") };
    moves.__nextly_seoAddressRecordMoves.set(ctx, move);
  }
  return move;
}

/**
 * Note where the record's move may be started from: the plugin's `init`,
 * outside any request and any transaction. A move first asked for inside a
 * save still runs from there, on a transaction of its own, rather than as a
 * savepoint of the save's that would roll back with it.
 */
export function prepareRecordMove(ctx: PluginContext): void {
  moveOf(ctx);
}

/**
 * Wait until the earlier record has moved: started once per context, and
 * started again by the next caller after one that failed.
 */
export function recordReady(ctx: PluginContext): Promise<void> {
  const move = moveOf(ctx);
  if (move.started === undefined) {
    const started = move.outside.runInAsyncScope(() =>
      moveEarlierRecord(ctx).then(count => {
        if (count > 0) announceRecordChanged(ctx);
      })
    );
    move.started = started;
    started.catch((error: unknown) => {
      if (move.started === started) move.started = undefined;
      ctx.logger.error("The SEO plugin could not move its address record", {
        error,
      });
    });
  }
  return move.started;
}
