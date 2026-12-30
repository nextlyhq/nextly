import type { PluginContext, PluginTransaction } from "@nextlyhq/plugin-sdk";
import { desc, eq, inArray, not } from "@nextlyhq/plugin-sdk/db";
import type { InferRow, PluginInsert } from "@nextlyhq/plugin-sdk/schema";

import { newRunId } from "../ledger/run-id";
import { allOf } from "../ledger/totals";
import { versionOrigins } from "../schema/tables";

/** The record of what made one version, as read. */
export type VersionOriginRow = InferRow<typeof versionOrigins>;

/** What a save made with AI records: its id and its time are made here. */
export type NewVersionOrigin = Omit<
  PluginInsert<typeof versionOrigins>,
  "id" | "at"
>;

interface Entry {
  readonly collection: string;
  readonly entryId: string;
}

/** Records what made the version a save just recorded, on that save's own transaction: one never stands without the other. */
export async function recordOrigin(
  tx: PluginTransaction,
  origin: NewVersionOrigin
): Promise<void> {
  await tx.insert(versionOrigins, {
    ...origin,
    id: newRunId(),
    at: new Date(),
  });
}

/** Whether what the run `runId` made is in an entry's field. */
export async function runIsRecorded(
  db: PluginContext["db"],
  runId: string
): Promise<boolean> {
  const { runId: column } = db.table(versionOrigins);
  return (
    (await db.select(versionOrigins).where(eq(column, runId)).first()) !== null
  );
}

/**
 * The fields of an entry something is recorded for: each found by a query for
 * one not found yet, so a long history is never read whole.
 */
export async function recordedFields(
  db: PluginContext["db"],
  entry: Entry
): Promise<string[]> {
  const table = db.table(versionOrigins);
  const ofEntry = [
    eq(table.collection, entry.collection),
    eq(table.entryId, entry.entryId),
  ] as const;
  const found: string[] = [];
  for (;;) {
    const next = await db
      .select(versionOrigins)
      .where(
        found.length === 0
          ? allOf(...ofEntry)
          : allOf(...ofEntry, not(inArray(table.field, found)))
      )
      .first();
    if (next === null) return found;
    found.push(next.field);
  }
}

/** One page of what is recorded for `fields` of an entry, newest first, and how much there is of it in all. */
export async function originsOf(
  db: PluginContext["db"],
  entry: Entry & { readonly fields: readonly string[] },
  { page, limit }: { readonly page: number; readonly limit: number }
): Promise<{ readonly rows: VersionOriginRow[]; readonly total: number }> {
  if (entry.fields.length === 0) return { rows: [], total: 0 };
  const table = db.table(versionOrigins);
  const asked = allOf(
    eq(table.collection, entry.collection),
    eq(table.entryId, entry.entryId),
    inArray(table.field, [...entry.fields])
  );
  const total = await db.select(versionOrigins).where(asked).count();
  const rows = await db
    .select(versionOrigins)
    .where(asked)
    .orderBy(desc(table.at), desc(table.id))
    .limit(limit)
    .offset((page - 1) * limit)
    .all();
  return { rows, total };
}
