import type { PluginArchiveTable } from "@nextlyhq/plugin-sdk";
import { eq, inArray } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { pageById, parsedRows, writeByKey } from "../ledger/archive";
import { cache } from "../schema/tables";
import { TASK_NAME } from "../task-name";

/**
 * How the kept answers go into an archive: as the usage ledger does, in this
 * site's own backups, so a restore brings them back, and never in an export
 * to another site, whose people and content they were made for are not
 * this site's. Every column is labelled `runtime`, the site's own working
 * record, and the table is kept in backups.
 */

/** A kept answer as an archive holds it, read as any outside input. */
const ARCHIVED_ENTRY = z.object({
  id: z.string().min(1).max(36),
  cacheKey: z.string().regex(/^[0-9a-f]{64}$/),
  taskOwner: z.string().min(1).max(214),
  taskName: TASK_NAME,
  // What the store wrote: the answer inside an object.
  output: z.object({ answer: z.unknown() }),
  lastUsedAt: z.coerce.date(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

/** Every column, labelled the site's own working record. */
const LABELS = Object.fromEntries(
  Object.keys(ARCHIVED_ENTRY.shape).map(column => [column, "runtime"])
) as Record<keyof typeof ARCHIVED_ENTRY.shape, "runtime">;

/**
 * The kept answers, a page at a time by id. An entry is matched by its key,
 * which is unique: the one a site holds under the key, whatever its id, is
 * the one the archive's replaces, so a batch handed again writes what it
 * wrote the first time.
 */
export const cacheArchiveTable: PluginArchiveTable = {
  labels: LABELS,
  keptInBackups: true,
  export: (ctx, page) => pageById(ctx, cache, page),
  import: async (ctx, batch) => {
    const rows = parsedRows("cache", ARCHIVED_ENTRY, batch.rows);
    await writeByKey(rows, row => row.cacheKey, {
      held: async keys => {
        const columns = ctx.db.table(cache);
        const held = await ctx.db
          .select(cache)
          .where(inArray(columns.cacheKey, keys))
          .all();
        return held.map(row => row.cacheKey);
      },
      // The held entry keeps its own id: only what it holds is replaced.
      update: async ({ id: _archivedId, ...entry }) => {
        const columns = ctx.db.table(cache);
        await ctx.db
          .update(cache, entry)
          .where(eq(columns.cacheKey, entry.cacheKey));
      },
      insert: rowsToAdd => ctx.db.insert(cache, rowsToAdd),
    });
  },
};
