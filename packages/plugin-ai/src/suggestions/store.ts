import { createHash } from "node:crypto";

import {
  aiSuggestionsLeftBehind,
  type PluginContext,
  type PluginTransaction,
} from "@nextlyhq/plugin-sdk";
import { asc, desc, eq, gt, lt } from "@nextlyhq/plugin-sdk/db";
import {
  isUniqueViolation,
  type InferRow,
  type PluginInsert,
} from "@nextlyhq/plugin-sdk/schema";

import { updateRunResult } from "../ledger/record";
import { newRunId } from "../ledger/run-id";
import { allOf } from "../ledger/totals";
import { suggestions } from "../schema/tables";

type Db = PluginContext["db"];

/** A suggestion as read. */
export type SuggestionRow = InferRow<typeof suggestions>;

/** A suggestion to keep: its id, its state and its key are made here. */
export type NewSuggestion = Omit<
  PluginInsert<typeof suggestions>,
  "id" | "state" | "openKey" | "createdAt" | "updatedAt"
>;

/** The state of a suggestion nobody has decided on. */
const WAITING = "waiting";

/** Tries made to replace a suggestion others keep replacing at the same moment. */
const KEEP_TRIES = 3;

/**
 * The key a waiting suggestion holds for its field, unique in the database,
 * so there is one per field however many runs finish at once.
 */
function openKeyOf(
  place: Pick<NewSuggestion, "collection" | "entryId" | "field">
): string {
  return createHash("sha256")
    .update(JSON.stringify([place.collection, place.entryId, place.field]))
    .digest("hex");
}

/**
 * Keeps a suggestion, and takes away the one waiting for the same field, its
 * run marked discarded, in one transaction: a person never weighs two answers
 * for one field. Of two runs that finish at once, the later insert breaks the
 * key's uniqueness and is tried again, now finding the other. Answers its id,
 * and those it took the place of.
 */
export async function keepSuggestion(
  db: Db,
  dialect: PluginContext["dialect"],
  suggestion: NewSuggestion
): Promise<{ id: string; replaced: SuggestionRow[] }> {
  const id = newRunId();
  const openKey = openKeyOf(suggestion);
  const keep = () =>
    db.transaction(async tx => {
      const table = tx.table(suggestions);
      const older = await tx
        .select(suggestions)
        .where(eq(table.openKey, openKey))
        .all();
      const replaced: SuggestionRow[] = [];
      for (const row of older) {
        if (await discard(tx, row)) replaced.push(row);
      }
      await tx.insert(suggestions, {
        ...suggestion,
        id,
        state: WAITING,
        openKey,
      });
      return { id, replaced };
    });
  for (let tries = 1; ; tries += 1) {
    try {
      return await keep();
    } catch (error) {
      if (tries >= KEEP_TRIES || !isUniqueViolation(dialect, error)) {
        throw error;
      }
    }
  }
}

/**
 * Takes a suggestion away while it still waits, and marks its run discarded;
 * one decided meanwhile is left as it is. Answers whether it was taken away.
 */
async function discard(
  tx: PluginTransaction,
  row: Pick<SuggestionRow, "id" | "runId">
): Promise<boolean> {
  const table = tx.table(suggestions);
  const removed = await tx
    .delete(suggestions)
    .where(allOf(eq(table.id, row.id), eq(table.state, WAITING)));
  if (removed === 0) return false;
  if (row.runId !== null) await updateRunResult(tx, row.runId, "discarded");
  return true;
}

/** Dismisses a waiting suggestion, in one transaction with its run; answers whether it still waited. */
export function dismiss(
  db: Db,
  row: Pick<SuggestionRow, "id" | "runId">
): Promise<boolean> {
  return db.transaction(tx => discard(tx, row));
}

/** One suggestion by its id, or null. */
export function findSuggestion(
  db: Db,
  id: string
): Promise<SuggestionRow | null> {
  const table = db.table(suggestions);
  return db.select(suggestions).where(eq(table.id, id)).first();
}

/** The suggestions waiting beside one entry's fields, newest first: one per field at most. */
export function waitingFor(
  db: Db,
  entry: { readonly collection: string; readonly entryId: string }
): Promise<SuggestionRow[]> {
  const table = db.table(suggestions);
  return db
    .select(suggestions)
    .where(
      allOf(
        eq(table.collection, entry.collection),
        eq(table.entryId, entry.entryId),
        eq(table.state, WAITING)
      )
    )
    .orderBy(desc(table.createdAt), desc(table.id))
    .all();
}

/**
 * Takes away up to `batch` suggestions made before `before` that still wait,
 * their runs marked discarded. Answers how many it found.
 */
export async function discardOlder(
  db: Db,
  before: Date,
  batch: number
): Promise<number> {
  const table = db.table(suggestions);
  const old = await db
    .select(suggestions)
    .where(allOf(eq(table.state, WAITING), lt(table.createdAt, before)))
    .orderBy(asc(table.createdAt), asc(table.id))
    .limit(batch)
    .all();
  if (old.length > 0) {
    await db.transaction(async tx => {
      for (const row of old) await discard(tx, row);
    });
  }
  return old.length;
}

/**
 * Looks at up to `batch` waiting suggestions after the id `after`, in the
 * order of their ids, and takes away those with nothing left to wait beside,
 * their runs marked discarded. Answers the last id it looked at, or null once
 * it has looked at every one.
 */
export async function discardLeftBehind(
  db: Db,
  after: string | null,
  batch: number
): Promise<string | null> {
  const table = db.table(suggestions);
  const waits = eq(table.state, WAITING);
  const rows = await db
    .select(suggestions)
    .where(after === null ? waits : allOf(waits, gt(table.id, after)))
    .orderBy(asc(table.id))
    .limit(batch)
    .all();
  const left = await aiSuggestionsLeftBehind(
    rows.map(({ collection, entryId, field }) => ({
      collection,
      id: entryId,
      field,
    }))
  );
  const gone = rows.filter((_row, at) => left[at] === true);
  if (gone.length > 0) {
    await db.transaction(async tx => {
      for (const row of gone) await discard(tx, row);
    });
  }
  return rows.length < batch ? null : (rows.at(-1)?.id ?? null);
}

/**
 * Marks a run discarded whose suggestion was taken away before the run's
 * ledger row was written, and so had no row to mark.
 */
export async function settleRun(
  db: Db,
  suggestion: { readonly id: string; readonly runId: string }
): Promise<void> {
  if ((await findSuggestion(db, suggestion.id)) === null) {
    await updateRunResult(db, suggestion.runId, "discarded");
  }
}
