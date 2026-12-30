import { createHash } from "node:crypto";

import {
  aiSuggestionsLeftBehind,
  type PluginContext,
  type PluginTransaction,
} from "@nextlyhq/plugin-sdk";
import { asc, desc, eq, gt, inArray, lt, or } from "@nextlyhq/plugin-sdk/db";
import {
  isUniqueViolation,
  type InferRow,
  type PluginInsert,
} from "@nextlyhq/plugin-sdk/schema";

import { updateRunResult } from "../ledger/record";
import { newRunId } from "../ledger/run-id";
import { allOf } from "../ledger/totals";
import type { KeptResult } from "../pipeline/types";
import { suggestions } from "../schema/tables";
import { attributionIn } from "../versions/attribution";
import { recordOrigin, runIsRecorded } from "../versions/record";

type Db = PluginContext["db"];

/** A suggestion as read. */
export type SuggestionRow = InferRow<typeof suggestions>;

/** A suggestion to keep: its id, its state and its key are made here. */
export type NewSuggestion = Omit<
  PluginInsert<typeof suggestions>,
  "id" | "state" | "openKey" | "createdAt" | "updatedAt"
>;

/** The state of every suggestion kept: a decision takes its row away. */
export const WAITING = "waiting";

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
 * key's uniqueness and is tried again, now finding the other. Answers its id.
 */
export async function keepSuggestion(
  db: Db,
  dialect: PluginContext["dialect"],
  suggestion: NewSuggestion
): Promise<string> {
  const id = newRunId();
  const openKey = openKeyOf(suggestion);
  const keep = () =>
    db.transaction(async tx => {
      const table = tx.table(suggestions);
      const older = await tx
        .select(suggestions)
        .where(eq(table.openKey, openKey))
        .all();
      for (const row of older) await discard(tx, row);
      await tx.insert(suggestions, {
        ...suggestion,
        id,
        state: WAITING,
        openKey,
      });
      return id;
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

/** Takes a suggestion away while it still waits; answers false for one decided meanwhile. */
async function take(tx: PluginTransaction, id: string): Promise<boolean> {
  const table = tx.table(suggestions);
  const removed = await tx
    .delete(suggestions)
    .where(allOf(eq(table.id, id), eq(table.state, WAITING)));
  return removed > 0;
}

/**
 * Takes a suggestion away while it still waits, and marks its run discarded;
 * one decided meanwhile is left as it is. Answers whether it was taken away.
 */
async function discard(
  tx: PluginTransaction,
  row: Pick<SuggestionRow, "id" | "runId">
): Promise<boolean> {
  if (!(await take(tx, row.id))) return false;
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

/**
 * Accepts a waiting suggestion as `acceptedBy`: the person's save, the record
 * of what made the version it recorded, and the run's answer marked kept, in
 * place of the suggestion and all in one transaction. A save refused leaves
 * the suggestion waiting, and of two accepts at once the second finds none.
 * Answers what the save answered, or null for that second.
 */
export function accept<T extends { readonly versionNo: number | null }>(
  db: Db,
  row: SuggestionRow,
  acceptedBy: string,
  save: () => Promise<T>
): Promise<T | null> {
  return db.transaction(async tx => {
    // Taken first, so a second accept waits here rather than saving too.
    if (!(await take(tx, row.id))) return null;
    const saved = await save();
    await recordOrigin(tx, {
      ...attributionIn(row),
      collection: row.collection,
      entryId: row.entryId,
      field: row.field,
      versionNo: saved.versionNo,
      via: "accepted",
      acceptedBy,
      suggestionId: row.id,
    });
    if (row.runId !== null) await updateRunResult(tx, row.runId, "kept");
    return saved;
  });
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
 * Settles a run whose suggestion was decided on before the run's ledger row
 * was written, and so had no row to mark: kept where a person accepted it,
 * discarded otherwise. A draft's run waits for nobody.
 */
export async function settleRun(
  db: Db,
  { runId, suggestionId }: KeptResult
): Promise<void> {
  if (suggestionId === null) return;
  if ((await findSuggestion(db, suggestionId)) !== null) return;
  const accepted = await runIsRecorded(db, runId);
  await updateRunResult(db, runId, accepted ? "kept" : "discarded");
}

/**
 * Puts suggestions of a backup back, each in place of the one held here under
 * its id or waiting for its field, whose run is discarded: all in one
 * transaction, so none is taken away without the one that replaces it.
 */
export async function restoreWaiting(
  db: Db,
  rows: readonly Omit<PluginInsert<typeof suggestions>, "openKey">[]
): Promise<void> {
  if (rows.length === 0) return;
  const restored = rows.map(row => ({ ...row, openKey: openKeyOf(row) }));
  const runs = new Set(restored.map(row => row.runId ?? null));
  await db.transaction(async tx => {
    const table = tx.table(suggestions);
    const ids = restored.flatMap(({ id }) => (id === undefined ? [] : [id]));
    const byKey = inArray(
      table.openKey,
      restored.map(row => row.openKey)
    );
    const held = await tx
      .select(suggestions)
      .where(or(inArray(table.id, ids), byKey) ?? byKey)
      .all();
    for (const row of held) {
      // The run of a suggestion put back goes on waiting with it.
      if (runs.has(row.runId)) await take(tx, row.id);
      else await discard(tx, row);
    }
    await tx.insert(suggestions, restored);
  });
}
