import { createHash } from "node:crypto";

import {
  NextlyError,
  type PluginContext,
  type PluginTransaction,
} from "@nextlyhq/plugin-sdk";
import { asc, eq, gt, inArray, isNull, lt, or } from "@nextlyhq/plugin-sdk/db";
import {
  isUniqueViolation,
  type InferRow,
  type PluginInsert,
} from "@nextlyhq/plugin-sdk/schema";

import { updateRunResult } from "../ledger/record";
import { newRunId } from "../ledger/run-id";
import { allOf } from "../ledger/totals";
import { suggestions as suggestionsTable } from "../schema/tables";

import { OPEN_STATES, type AISuggestionState } from "./states";

/** A suggestion as read. */
export type SuggestionRow = InferRow<typeof suggestionsTable>;

/** A suggestion as written: its id is made here. */
export type NewSuggestion = Omit<
  PluginInsert<typeof suggestionsTable>,
  | "id"
  | "state"
  | "reviewerId"
  | "reviewedAt"
  | "createdAt"
  | "updatedAt"
  | "openKey"
>;

type Db = PluginContext["db"] | PluginTransaction;

/** How many of a document's suggestions one read takes, a list reading them batch by batch. */
const DOCUMENT_BATCH = 200;

/** Where a suggestion goes, as its rows are found by. */
export interface Target {
  readonly collection: string;
  readonly entryId: string;
  readonly field: string;
  readonly language: string | null;
}

/** The condition matching one target's rows, a null language matched as null. */
function targetIs(db: Db, target: Target) {
  const table = db.table(suggestionsTable);
  return allOf(
    eq(table.collection, target.collection),
    eq(table.entryId, target.entryId),
    eq(table.field, target.field),
    target.language === null
      ? isNull(table.language)
      : eq(table.language, target.language)
  );
}

/**
 * The key an open suggestion holds for its target (collection, entry, field,
 * language), unique among open suggestions: a SHA-256 of the four, a null
 * language spelled as none. Set while a suggestion is open, cleared once it
 * is accepted, so the database itself holds one open suggestion per target,
 * however many runs finish at once.
 */
export function openKeyOf(target: Target): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        target.collection,
        target.entryId,
        target.field,
        target.language,
      ])
    )
    .digest("hex");
}

/** Tries a replacement makes before it gives up on a target others keep taking. */
const KEEP_TRIES = 3;

/**
 * Keeps a new suggestion, `waiting`, and removes any open one for the same
 * target (collection, entry, field, language) in the same transaction: one
 * open suggestion per field and language, the newer replacing the older, so
 * a person never weighs two AI answers for one field. The runs of those it
 * replaced are marked discarded in that transaction too, so a replacement
 * and their settling stand or fall together: no run is left waiting on a
 * suggestion that is gone. Answers the row kept and the rows it replaced.
 *
 * The one open suggestion per target is the database's to keep: the new row
 * carries the target's open key ({@link openKeyOf}), unique among open rows.
 * Two runs finishing at once may both find nothing to replace; the second
 * insert then breaks that uniqueness, its transaction is undone, and it is
 * tried again, now finding and replacing the first.
 */
export async function keepSuggestion(
  db: PluginContext["db"],
  dialect: PluginContext["dialect"],
  input: NewSuggestion
): Promise<{ kept: SuggestionRow; replaced: SuggestionRow[] }> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await keepOnce(db, input);
    } catch (error) {
      if (!isUniqueViolation(dialect, error) || tries >= KEEP_TRIES) {
        throw error;
      }
    }
  }
}

/** One try of {@link keepSuggestion}, in one transaction. */
function keepOnce(
  db: PluginContext["db"],
  input: NewSuggestion
): Promise<{ kept: SuggestionRow; replaced: SuggestionRow[] }> {
  const id = newRunId();
  const target: Target = {
    collection: input.collection,
    entryId: input.entryId,
    field: input.field,
    language: input.language ?? null,
  };
  return db.transaction(async tx => {
    const table = tx.table(suggestionsTable);
    const open = allOf(targetIs(tx, target), openNow(tx));
    const found = await tx.select(suggestionsTable).where(open).all();
    // Only those still open when removed: one a person accepted meanwhile
    // is their review, and stays.
    const gone = new Set(
      await removeStillOpen(
        tx,
        found.map(row => row.id)
      )
    );
    const replaced = found.filter(row => gone.has(row.id));
    for (const older of replaced) {
      if (older.runId !== null) {
        await updateRunResult(tx, older.runId, "discarded");
      }
    }
    await tx.insert(suggestionsTable, {
      ...input,
      id,
      state: "waiting",
      openKey: openKeyOf(target),
    });
    const kept = await tx
      .select(suggestionsTable)
      .where(eq(table.id, id))
      .first();
    if (kept === null) {
      throw NextlyError.internal({
        logContext: { reason: "ai-suggestion-not-read-back" },
      });
    }
    return { kept, replaced };
  });
}

/** One suggestion by its id, or null. */
export function findSuggestion(
  db: Db,
  id: string
): Promise<SuggestionRow | null> {
  const table = db.table(suggestionsTable);
  return db.select(suggestionsTable).where(eq(table.id, id)).first();
}

/**
 * Every one of a document's suggestions, newest first: those still open, or
 * every one with `all`. Read batch by batch, each batch after the last one's
 * id, so however many there are none is left out or read twice, and a row
 * added or removed meanwhile moves no other between batches. A list pages
 * what its caller may read of these, so its page facts count them all.
 */
export async function suggestionsForDocument(
  db: Db,
  collection: string,
  entryId: string,
  all: boolean
): Promise<SuggestionRow[]> {
  const table = db.table(suggestionsTable);
  const ofDocument = allOf(
    eq(table.collection, collection),
    eq(table.entryId, entryId)
  );
  // One moment's rule for what is open, so every batch is read by the same.
  const wanted = all ? ofDocument : allOf(ofDocument, openNow(db));
  const rows: SuggestionRow[] = [];
  for (;;) {
    const last = rows.at(-1);
    const batch = await db
      .select(suggestionsTable)
      .where(last === undefined ? wanted : allOf(wanted, gt(table.id, last.id)))
      .orderBy(asc(table.id))
      .limit(DOCUMENT_BATCH)
      .all();
    rows.push(...batch);
    if (batch.length < DOCUMENT_BATCH) break;
  }
  return rows.sort(newestFirst);
}

/** Newest first, by when made, then by id, as a list of suggestions is ordered. */
function newestFirst(a: SuggestionRow, b: SuggestionRow): number {
  const made = b.createdAt.getTime() - a.createdAt.getTime();
  if (made !== 0) return made;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * A document's claims whose lease has lapsed: accepts that stopped mid-save,
 * which its list settles before reading it, found by their own condition
 * rather than among a list's rows, so none is missed however long it is.
 */
export function lapsedClaimsOfDocument(
  db: Db,
  collection: string,
  entryId: string
): Promise<SuggestionRow[]> {
  const table = db.table(suggestionsTable);
  return db
    .select(suggestionsTable)
    .where(
      allOf(
        eq(table.collection, collection),
        eq(table.entryId, entryId),
        lapsedClaim(db)
      )
    )
    .all();
}

/**
 * Moves a suggestion from one of `from` to `to`, setting `set` beside it, in
 * one guarded statement: a suggestion already moved on (decided twice at
 * once, or removed) changes nothing. Answers whether it moved.
 */
export async function moveSuggestion(
  db: Db,
  id: string,
  from: readonly AISuggestionState[],
  to: AISuggestionState,
  set: {
    reviewerId?: string | null;
    reviewedAt?: Date | null;
    openKey?: string | null;
  } = {}
): Promise<boolean> {
  const table = db.table(suggestionsTable);
  const changed = await db
    .update(suggestionsTable, { state: to, updatedAt: new Date(), ...set })
    .where(allOf(eq(table.id, id), inArray(table.state, [...from])));
  return changed > 0;
}

/**
 * A batch of up to `batch` suggestions past their keeping: open ones made
 * before `openBefore`, accepted ones accepted before `acceptedBefore`. Read
 * by state and date, which the `(state, createdAt)` index serves.
 */
export async function expiredSuggestions(
  db: Db,
  openBefore: Date,
  acceptedBefore: Date,
  batch: number
): Promise<SuggestionRow[]> {
  const table = db.table(suggestionsTable);
  const open = await db
    .select(suggestionsTable)
    .where(allOf(openNow(db), lt(table.createdAt, openBefore)))
    .orderBy(asc(table.createdAt), asc(table.id))
    .limit(batch)
    .all();
  if (open.length >= batch) return open;
  const accepted = await db
    .select(suggestionsTable)
    .where(
      allOf(eq(table.state, "accepted"), lt(table.reviewedAt, acceptedBefore))
    )
    .orderBy(asc(table.createdAt), asc(table.id))
    .limit(batch - open.length)
    .all();
  return [...open, ...accepted];
}

/**
 * How long an accept's claim (`accepting`) holds a suggestion: long enough
 * for its save, short enough that one whose process stopped mid-save is open
 * again soon after, rather than held for good.
 */
export const ACCEPT_CLAIM_LEASE_MS: number = 5 * 60_000;

/** When a claim made before it has lapsed, at `now`. */
function leaseCutoff(now: number): Date {
  return new Date(now - ACCEPT_CLAIM_LEASE_MS);
}

/**
 * The condition matching suggestions open now: waiting or outdated, or
 * claimed by an accept whose lease has lapsed (claimed, `reviewedAt`, before
 * the lease's length ago). A live claim is not open: it still blocks a second
 * accept, a dismissal and a replacement.
 */
function openNow(db: Db, now: number = Date.now()) {
  const table = db.table(suggestionsTable);
  return (
    or(inArray(table.state, [...OPEN_STATES]), lapsedClaim(db, now)) ??
    inArray(table.state, [...OPEN_STATES])
  );
}

/**
 * The condition matching a claim whose lease has lapsed at `now`: claimed by
 * an accept (`accepting`), `reviewedAt`, before the lease's length ago. The
 * one spelling of a lapsed claim, which what is open now, recovery's hold on
 * a claim and a document's lapsed claims all read.
 */
function lapsedClaim(db: Db, now: number = Date.now()) {
  const table = db.table(suggestionsTable);
  return allOf(
    eq(table.state, "accepting"),
    lt(table.reviewedAt, leaseCutoff(now))
  );
}

/** Whether `row` is open now, by the rule {@link openNow} applies in the database. */
export function isOpenNow(
  row: SuggestionRow,
  now: number = Date.now()
): boolean {
  if (OPEN_STATES.some(state => state === row.state)) return true;
  return (
    row.state === "accepting" &&
    row.reviewedAt !== null &&
    row.reviewedAt.getTime() < leaseCutoff(now).getTime()
  );
}

/**
 * One accept's claim on a suggestion: who made it, and when. Its identity,
 * which the claim's end (its completion, or its put-back) must match, so an
 * accept whose claim lapsed and was taken again can't end the newer one.
 */
export interface Claim {
  readonly reviewerId: string;
  readonly reviewedAt: Date;
}

/**
 * Whose claim an end matches: one accept's own ({@link Claim}), or any claim
 * whose lease has lapsed (recovery's).
 */
export type ClaimHolder = Claim | "lapsed";

/**
 * Claims a suggestion for a person's accept (`accepting`), in one guarded
 * statement: only one open now (a lapsed claim counts as open). Answers the
 * claim made, or null where it wasn't. Its time is kept to the whole second,
 * so every dialect stores it as given and the claim's fence finds it; two
 * claims of one suggestion are a lease apart.
 */
export async function claimForAccept(
  db: Db,
  id: string,
  set: { reviewerId: string; reviewedAt: Date }
): Promise<Claim | null> {
  const table = db.table(suggestionsTable);
  const claim: Claim = {
    reviewerId: set.reviewerId,
    reviewedAt: new Date(Math.floor(set.reviewedAt.getTime() / 1000) * 1000),
  };
  const changed = await db
    .update(suggestionsTable, {
      state: "accepting",
      updatedAt: new Date(),
      openKey: null,
      ...claim,
    })
    .where(allOf(eq(table.id, id), openNow(db)));
  return changed > 0 ? claim : null;
}

/** The condition matching suggestion `id` while `holder` holds its claim. */
function claimHeld(db: Db, id: string, holder: ClaimHolder) {
  const table = db.table(suggestionsTable);
  return allOf(
    eq(table.id, id),
    holder === "lapsed"
      ? lapsedClaim(db)
      : allOf(
          eq(table.state, "accepting"),
          eq(table.reviewerId, holder.reviewerId),
          eq(table.reviewedAt, holder.reviewedAt)
        )
  );
}

/**
 * Ends `claim` as accepted, its save done, in one guarded statement: only
 * while that claim still holds the suggestion. Answers whether it did.
 */
export async function completeClaim(
  db: Db,
  id: string,
  claim: Claim
): Promise<boolean> {
  const changed = await db
    .update(suggestionsTable, { state: "accepted", updatedAt: new Date() })
    .where(claimHeld(db, id, claim));
  return changed > 0;
}

/**
 * Reopens a claim `holder` holds, as `to` with its target's open key, in one
 * guarded statement: a claim someone else holds, or one already settled, is
 * left. Throws the database's unique refusal where a newer suggestion holds
 * the target's key, for the caller to settle the claim as superseded.
 */
export async function reopenClaim(
  db: Db,
  id: string,
  to: AISuggestionState,
  openKey: string,
  holder: ClaimHolder
): Promise<boolean> {
  const changed = await db
    .update(suggestionsTable, {
      state: to,
      reviewerId: null,
      reviewedAt: null,
      openKey,
      updatedAt: new Date(),
    })
    .where(claimHeld(db, id, holder));
  return changed > 0;
}

/** Removes a claim `holder` holds, in one guarded statement; answers whether it did. */
export async function removeClaim(
  db: Db,
  id: string,
  holder: ClaimHolder
): Promise<boolean> {
  const removed = await db
    .delete(suggestionsTable)
    .where(claimHeld(db, id, holder));
  return removed > 0;
}

/** Removes a suggestion open now, in one guarded statement; answers whether it was. */
export async function removeOpenSuggestion(
  db: Db,
  id: string
): Promise<boolean> {
  const table = db.table(suggestionsTable);
  const removed = await db
    .delete(suggestionsTable)
    .where(allOf(eq(table.id, id), openNow(db)));
  return removed > 0;
}

/**
 * Removes the suggestions `ids` names that are still open, in one guarded
 * statement, and answers the ids it removed: those no longer there after it.
 * One a person accepted after it was read is left, and isn't among them, so
 * nothing is decided for it (its run isn't discarded).
 */
export async function removeStillOpen(
  db: Db,
  ids: readonly string[]
): Promise<string[]> {
  if (ids.length === 0) return [];
  const table = db.table(suggestionsTable);
  await db
    .delete(suggestionsTable)
    .where(allOf(inArray(table.id, [...ids]), openNow(db)));
  const left = await db
    .select(suggestionsTable)
    .where(inArray(table.id, [...ids]))
    .all();
  const stayed = new Set(left.map(row => row.id));
  return ids.filter(id => !stayed.has(id));
}

/**
 * Removes those of `rows` still open and still holding the open key they
 * were read with, in one guarded statement, and answers the ids it removed:
 * one accepted, claimed or reopened under another key since it was read is
 * left as it is.
 */
export async function removeStillOpenHolding(
  db: Db,
  rows: readonly { readonly id: string; readonly openKey: string }[]
): Promise<string[]> {
  if (rows.length === 0) return [];
  const table = db.table(suggestionsTable);
  const ids = rows.map(row => row.id);
  await db.delete(suggestionsTable).where(
    allOf(
      inArray(table.id, ids),
      inArray(
        table.openKey,
        rows.map(row => row.openKey)
      ),
      openNow(db)
    )
  );
  const left = await db
    .select(suggestionsTable)
    .where(inArray(table.id, ids))
    .all();
  const stayed = new Set(left.map(row => row.id));
  return ids.filter(id => !stayed.has(id));
}

/**
 * Brings a run's ledger row in line with what has become of its suggestion
 * by now, once the row is written: discarded where the suggestion is gone
 * (replaced by a newer run's, dismissed or expired), kept where a person's
 * accept is done, and left waiting while it is open or an accept has only
 * claimed it (its save may still fail, and put it back). A decision made
 * before the row existed fell on no row; this makes it. Guarded, as every
 * decision on the ledger is: only a waiting row changes.
 */
export async function settleRunOf(
  db: PluginContext["db"],
  suggestionId: string,
  runId: string
): Promise<void> {
  const row = await findSuggestion(db, suggestionId);
  if (row === null) {
    await updateRunResult(db, runId, "discarded");
  } else if (row.state === "accepted") {
    await updateRunResult(db, runId, "kept");
  }
}

/** Removes the suggestions `ids` names that are still in `state`; answers how many. */
export async function removeSuggestionsIn(
  db: Db,
  ids: readonly string[],
  state: readonly AISuggestionState[]
): Promise<number> {
  if (ids.length === 0) return 0;
  const table = db.table(suggestionsTable);
  return db
    .delete(suggestionsTable)
    .where(
      allOf(inArray(table.id, [...ids]), inArray(table.state, [...state]))
    );
}
