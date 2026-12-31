import {
  NextlyError,
  type PluginArchivePage,
  type PluginArchiveRows,
  type PluginArchiveTable,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import { asc, eq, gt, inArray } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import type {
  cache,
  settings,
  suggestions,
  versionOrigins,
} from "../schema/tables";
import { TASK_NAME } from "../task-name";

import { MONTH } from "./month";
import { groupKeyOf } from "./rollup";
import { usageMonthlyTable, usageTable } from "./tables";
import { allOf, type Condition } from "./totals";

/**
 * How the ledger and its monthly totals go into an archive: in this site's
 * own backups, so a restore brings back the site's usage and the spend
 * counters made again from it; never in an export to another site, whose
 * spend is its own. Every column is labelled `runtime`, the site's own
 * working record, and the tables are kept in backups.
 */

/** A whole number as an archive holds it: a number, or the text a database gave a big one as. */
const WHOLE = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
  .transform(Number);

/** A ledger row as an archive holds it, read as any outside input. */
const ARCHIVED_ROW = z.object({
  id: z.string().min(1).max(36),
  at: z.coerce.date(),
  month: z.string().regex(MONTH),
  taskOwner: z.string().min(1).max(214),
  taskName: TASK_NAME,
  taskVersion: z.number().int().nullable(),
  provider: z.string().max(40).nullable(),
  model: z.string().max(200).nullable(),
  role: z.string().min(1).max(20),
  tokensIn: WHOLE,
  tokensOut: WHOLE,
  costMicroUsd: WHOLE.nullable(),
  personId: z.string().max(36).nullable(),
  agentId: z.string().max(64).nullable(),
  startedBy: z.string().min(1).max(20),
  jobId: z.string().max(64).nullable(),
  result: z.string().min(1).max(20),
});

/** A monthly total as an archive holds it. */
const ARCHIVED_TOTAL = z.object({
  id: z.string().min(1).max(36),
  month: z.string().regex(MONTH),
  personId: z.string().max(36).nullable(),
  taskOwner: z.string().min(1).max(214),
  taskName: TASK_NAME,
  provider: z.string().max(40).nullable(),
  model: z.string().max(200).nullable(),
  runs: WHOLE,
  tokensIn: WHOLE,
  tokensOut: WHOLE,
  costMicroUsd: WHOLE,
});

/**
 * One page of `table`'s rows by id, after the page before's last id, at most
 * `page.limit` of them: keyset paging, so a table that changes between pages
 * neither skips nor repeats a row. The cursor is null after a short page.
 * Given `only`, the rows it holds for and no other.
 */
export async function pageById(
  ctx: PluginContext,
  table:
    | typeof usageTable
    | typeof usageMonthlyTable
    | typeof settings
    | typeof cache
    | typeof suggestions
    | typeof versionOrigins,
  page: PluginArchivePage,
  only?: Condition
): Promise<PluginArchiveRows> {
  const columns = ctx.db.table(table);
  const query = ctx.db.select(table).orderBy(asc(columns.id)).limit(page.limit);
  const after =
    typeof page.cursor === "string" ? gt(columns.id, page.cursor) : undefined;
  const where =
    after !== undefined && only !== undefined
      ? allOf(only, after)
      : (only ?? after);
  const rows = await (where === undefined ? query : query.where(where)).all();
  const last = rows.at(-1);
  return {
    rows,
    cursor: rows.length === page.limit && last !== undefined ? last.id : null,
  };
}

/** `rows` parsed by `shape`, refused naming the table when one isn't a row of it. */
export function parsedRows<TShape extends z.ZodType>(
  table: string,
  shape: TShape,
  rows: readonly unknown[]
): z.infer<TShape>[] {
  return rows.map(row => {
    const parsed = shape.safeParse(row);
    if (!parsed.success) {
      throw NextlyError.invalidInput({
        message: `A row of the AI package's "${table}" table in the archive isn't one it can restore.`,
        logContext: { reason: "ai-archive-row-invalid", table },
      });
    }
    return parsed.data;
  });
}

/** Every column of a table, labelled the site's own working record. */
export function runtimeLabels(
  columns: readonly string[]
): Record<string, "runtime"> {
  return Object.fromEntries(columns.map(column => [column, "runtime"]));
}

/** The ledger: one row per run, a page at a time by id. */
export const usageArchiveTable: PluginArchiveTable = {
  labels: runtimeLabels(Object.keys(ARCHIVED_ROW.shape)),
  keptInBackups: true,
  export: (ctx, page) => pageById(ctx, usageTable, page),
  // A batch handed again (a run that stopped part-way) writes what it wrote
  // the first time: each row is matched by its id, updated where it is, and
  // added where it isn't.
  import: async (ctx, batch) => {
    const rows = parsedRows("usage", ARCHIVED_ROW, batch.rows);
    await writeByKey(rows, row => row.id, {
      held: async ids => {
        const columns = ctx.db.table(usageTable);
        const held = await ctx.db
          .select(usageTable)
          .where(inArray(columns.id, ids))
          .all();
        return held.map(row => row.id);
      },
      update: async row => {
        const columns = ctx.db.table(usageTable);
        await ctx.db
          .update(usageTable, row)
          .where(inArray(columns.id, [row.id]));
      },
      insert: rowsToAdd => ctx.db.insert(usageTable, rowsToAdd),
    });
  },
};

/**
 * The monthly totals older rows were rolled into, a page at a time by id.
 * Each total's group key travels with it but is made again from the row on
 * the way in ({@link groupKeyOf}), as it is the row's own identity and not
 * outside input to trust; a total is matched by that key, which is unique,
 * so the one a site holds for the group, whatever its id, is the one the
 * archive's replaces.
 */
export const usageMonthlyArchiveTable: PluginArchiveTable = {
  labels: runtimeLabels([...Object.keys(ARCHIVED_TOTAL.shape), "groupKey"]),
  keptInBackups: true,
  export: (ctx, page) => pageById(ctx, usageMonthlyTable, page),
  import: async (ctx, batch) => {
    const rows = parsedRows("usage_monthly", ARCHIVED_TOTAL, batch.rows).map(
      row => ({ ...row, groupKey: groupKeyOf(row) })
    );
    await writeByKey(rows, row => row.groupKey, {
      held: async keys => {
        const columns = ctx.db.table(usageMonthlyTable);
        const held = await ctx.db
          .select(usageMonthlyTable)
          .where(inArray(columns.groupKey, keys))
          .all();
        return held.flatMap(total =>
          total.groupKey === null ? [] : [total.groupKey]
        );
      },
      // The held total keeps its own id: only what it counts is replaced.
      update: async ({ id: _archivedId, ...counts }) => {
        const columns = ctx.db.table(usageMonthlyTable);
        await ctx.db
          .update(usageMonthlyTable, counts)
          .where(eq(columns.groupKey, counts.groupKey));
      },
      insert: rowsToAdd => ctx.db.insert(usageMonthlyTable, rowsToAdd),
    });
  },
};

/** How one table's rows are read, replaced and added by their key. */
export interface ByKey<TRow> {
  /** Of `keys`, the ones a row here already has. */
  readonly held: (keys: string[]) => Promise<readonly string[]>;
  readonly update: (row: TRow) => Promise<void>;
  readonly insert: (rows: TRow[]) => Promise<void>;
}

/**
 * `rows` written by their keys (`keyOf`): the ones already here replaced,
 * the others added in one statement. Read first rather than inserted and
 * caught, as a failed insert ends a PostgreSQL transaction, and an update
 * that changes nothing counts no rows on MySQL. A key is an id or a hex
 * digest, which compare the same under any collation.
 */
export async function writeByKey<TRow>(
  rows: readonly TRow[],
  keyOf: (row: TRow) => string,
  table: ByKey<TRow>
): Promise<void> {
  if (rows.length === 0) return;
  const here = new Set(await table.held(rows.map(keyOf)));
  for (const row of rows.filter(each => here.has(keyOf(each)))) {
    await table.update(row);
  }
  const added = rows.filter(each => !here.has(keyOf(each)));
  if (added.length > 0) await table.insert(added);
}
