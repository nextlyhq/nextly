import type { PluginArchiveTable, PluginContext } from "@nextlyhq/plugin-sdk";
import { eq, inArray } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { pageById, parsedRows, writeByKey } from "../ledger/archive";
import { updateRunResult } from "../ledger/record";
import { suggestions, versionOrigins } from "../schema/tables";
import { TASK_NAME } from "../task-name";

import { removeStillOpenHolding } from "./store";

/**
 * How suggestions and the record of what AI made each version with go into
 * an archive: as the usage ledger does, in this site's own backups, so a
 * restore brings back what was waiting for review and who accepted what, and
 * never in an export to another site, whose content and people they are not.
 * Every column is labelled `runtime`, the site's own working record, and
 * both tables are kept in backups. A row is matched by its id.
 */

/** Text a column may be empty in. */
const OPTIONAL = (max: number) => z.string().max(max).nullable();

/** A suggestion as an archive holds it, read as any outside input. */
const ARCHIVED_SUGGESTION = z.object({
  id: z.string().min(1).max(36),
  collection: z.string().min(1).max(100),
  entryId: z.string().min(1).max(64),
  field: z.string().min(1).max(200),
  language: OPTIONAL(35),
  // What the store wrote: the value inside an object.
  proposedValue: z.object({ value: z.unknown() }),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  taskOwner: z.string().min(1).max(214),
  taskName: TASK_NAME,
  runId: OPTIONAL(36),
  state: z.enum(["waiting", "outdated", "accepting", "accepted"]),
  reviewerId: OPTIONAL(36),
  reviewedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  taskVersion: z.number().int().nullable(),
  provider: OPTIONAL(40),
  model: OPTIONAL(200),
  personId: OPTIONAL(36),
  agentId: OPTIONAL(64),
  agentName: OPTIONAL(191),
  startedBy: OPTIONAL(20),
  madeByKeyId: OPTIONAL(36),
  openKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});

/** A version's AI origin as an archive holds it. */
const ARCHIVED_ORIGIN = z.object({
  id: z.string().min(1).max(36),
  collection: z.string().min(1).max(100),
  entryId: z.string().min(1).max(64),
  language: OPTIONAL(35),
  versionNo: z.number().int().nullable(),
  via: z.enum(["draft", "accepted"]),
  suggestionId: OPTIONAL(36),
  reviewerId: OPTIONAL(36),
  taskOwner: z.string().min(1).max(214),
  taskName: TASK_NAME,
  taskVersion: z.number().int().nullable(),
  provider: z.string().min(1).max(40),
  model: z.string().min(1).max(200),
  personId: OPTIONAL(36),
  agentId: OPTIONAL(64),
  agentName: OPTIONAL(191),
  startedBy: z.string().min(1).max(20),
  madeByKeyId: OPTIONAL(36),
  runId: OPTIONAL(36),
  at: z.coerce.date(),
});

/** Every column of `shape`, labelled the site's own working record. */
function runtimeLabels(shape: z.ZodObject): Record<string, "runtime"> {
  return Object.fromEntries(
    Object.keys(shape.shape).map(column => [column, "runtime"])
  );
}

/** The ids of `table`'s rows among `ids` this site holds. */
async function heldIds(
  ctx: PluginContext,
  table: typeof suggestions | typeof versionOrigins,
  ids: string[]
): Promise<string[]> {
  const columns = ctx.db.table(table);
  const held = await ctx.db.select(table).where(inArray(columns.id, ids)).all();
  return held.map(row => row.id);
}

/**
 * Removes the site's open suggestions that hold an open key one of `rows`
 * holds under another id, and marks their runs discarded, in one
 * transaction: the clashing rows are read there, and removed only while
 * still open and still holding that key, so one accepted meanwhile stays; a
 * run is discarded only for a row actually removed, as a replacement does.
 */
async function replaceOpenClashes(
  ctx: PluginContext,
  rows: readonly { id: string; openKey: string | null }[]
): Promise<void> {
  const keyed = rows.filter(
    (row): row is { id: string; openKey: string } => row.openKey !== null
  );
  if (keyed.length === 0) return;
  const archivedIdOf = new Map(keyed.map(row => [row.openKey, row.id]));
  await ctx.db.transaction(async tx => {
    const held = await tx
      .select(suggestions)
      .where(
        inArray(
          tx.table(suggestions).openKey,
          keyed.map(row => row.openKey)
        )
      )
      .all();
    const clashing = held.flatMap(row =>
      row.openKey !== null && archivedIdOf.get(row.openKey) !== row.id
        ? [{ id: row.id, openKey: row.openKey, runId: row.runId }]
        : []
    );
    const removed = new Set(await removeStillOpenHolding(tx, clashing));
    for (const row of clashing) {
      if (row.runId !== null && removed.has(row.id)) {
        await updateRunResult(tx, row.runId, "discarded");
      }
    }
  });
}

/** The suggestions, a page at a time by id; one held under an id is replaced. */
export const suggestionsArchiveTable: PluginArchiveTable = {
  labels: runtimeLabels(ARCHIVED_SUGGESTION),
  keptInBackups: true,
  export: (ctx, page) => pageById(ctx, suggestions, page),
  import: async (ctx, batch) => {
    const rows = parsedRows("suggestions", ARCHIVED_SUGGESTION, batch.rows);
    // An open row restored where the site holds another open suggestion for
    // the same target (its open key) replaces it: one open suggestion per
    // target, the archive's, rather than a restore the unique key refuses.
    await replaceOpenClashes(ctx, rows);
    await writeByKey(rows, row => row.id, {
      held: ids => heldIds(ctx, suggestions, ids),
      update: async row => {
        const columns = ctx.db.table(suggestions);
        await ctx.db.update(suggestions, row).where(eq(columns.id, row.id));
      },
      insert: rowsToAdd => ctx.db.insert(suggestions, rowsToAdd),
    });
  },
};

/** The versions' AI origins, a page at a time by id; one held under an id is replaced. */
export const versionOriginsArchiveTable: PluginArchiveTable = {
  labels: runtimeLabels(ARCHIVED_ORIGIN),
  keptInBackups: true,
  export: (ctx, page) => pageById(ctx, versionOrigins, page),
  import: async (ctx, batch) => {
    const rows = parsedRows("version_origins", ARCHIVED_ORIGIN, batch.rows);
    await writeByKey(rows, row => row.id, {
      held: ids => heldIds(ctx, versionOrigins, ids),
      update: async row => {
        const columns = ctx.db.table(versionOrigins);
        await ctx.db.update(versionOrigins, row).where(eq(columns.id, row.id));
      },
      insert: rowsToAdd => ctx.db.insert(versionOrigins, rowsToAdd),
    });
  },
};
