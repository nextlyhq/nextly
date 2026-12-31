import type { PluginArchiveTable } from "@nextlyhq/plugin-sdk";
import { eq, inArray } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import {
  pageById,
  parsedRows,
  runtimeLabels,
  writeByKey,
} from "../ledger/archive";
import { versionOrigins } from "../schema/tables";
import { TASK_NAME } from "../task-name";

/** What made a stored result, as an archive holds it, read as any outside input. */
export const ARCHIVED_ATTRIBUTION: {
  taskOwner: z.ZodType<string>;
  taskName: z.ZodType<string>;
  taskVersion: z.ZodType<number | null>;
  provider: z.ZodType<string | null>;
  model: z.ZodType<string | null>;
  personId: z.ZodType<string | null>;
  agentId: z.ZodType<string | null>;
  agentName: z.ZodType<string | null>;
  runId: z.ZodType<string | null>;
} = {
  taskOwner: z.string().min(1).max(214),
  taskName: TASK_NAME,
  taskVersion: z.number().int().nullable(),
  provider: z.string().max(40).nullable(),
  model: z.string().max(200).nullable(),
  personId: z.string().max(36).nullable(),
  agentId: z.string().max(64).nullable(),
  agentName: z.string().max(191).nullable(),
  runId: z.string().max(36).nullable(),
};

const ARCHIVED_ORIGIN = z.object({
  id: z.string().min(1).max(36),
  collection: z.string().min(1).max(100),
  entryId: z.string().min(1).max(64),
  field: z.string().min(1).max(200),
  versionNo: z.number().int().positive().nullable(),
  via: z.enum(["draft", "accepted"]),
  acceptedBy: z.string().max(36).nullable(),
  suggestionId: z.string().max(36).nullable(),
  ...ARCHIVED_ATTRIBUTION,
  at: z.coerce.date(),
});

/**
 * The record of what AI made versions with, in this site's own backups as the
 * usage ledger is, and never in an export to another site: it names this
 * site's people and entries. A page at a time by id; a row is matched by its
 * id, so a batch handed again writes what it wrote the first time.
 */
export const versionOriginsArchiveTable: PluginArchiveTable = {
  labels: runtimeLabels(Object.keys(ARCHIVED_ORIGIN.shape)),
  keptInBackups: true,
  export: (ctx, page) => pageById(ctx, versionOrigins, page),
  import: async (ctx, batch) => {
    const rows = parsedRows("version_origins", ARCHIVED_ORIGIN, batch.rows);
    const columns = ctx.db.table(versionOrigins);
    await writeByKey(rows, row => row.id, {
      held: async ids =>
        (
          await ctx.db
            .select(versionOrigins)
            .where(inArray(columns.id, ids))
            .all()
        ).map(row => row.id),
      update: async row => {
        await ctx.db.update(versionOrigins, row).where(eq(columns.id, row.id));
      },
      insert: added => ctx.db.insert(versionOrigins, added),
    });
  },
};
