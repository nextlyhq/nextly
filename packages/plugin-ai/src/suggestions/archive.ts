import type { PluginArchiveTable } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { pageById, parsedRows, runtimeLabels } from "../ledger/archive";
import { suggestions } from "../schema/tables";
import { ARCHIVED_ATTRIBUTION } from "../versions/archive";

import { READS } from "./shown";
import { restoreWaiting, WAITING } from "./store";

const ARCHIVED_SUGGESTION = z.object({
  id: z.string().min(1).max(36),
  collection: z.string().min(1).max(100),
  entryId: z.string().min(1).max(64),
  field: z.string().min(1).max(200),
  language: z.string().max(35).nullable(),
  // What the store wrote: the value inside an object.
  proposedValue: z.object({ value: z.unknown() }),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  readFields: READS.nullable(),
  state: z.literal(WAITING),
  reviewerId: z.string().max(36).nullable(),
  reviewedAt: z.coerce.date().nullable(),
  ...ARCHIVED_ATTRIBUTION,
  // As the ledger's rows keep theirs: with the site's own jobs it names one
  // again, and where there is no such job it names none. A backup made before
  // the column says nothing.
  jobId: z.string().max(64).nullable().default(null),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

/** Whether a row says it is in another state than waiting: one decided on, which nothing puts back. */
function isDecided(row: unknown): boolean {
  const { state } = (row ?? {}) as { state?: unknown };
  return typeof state === "string" && state !== WAITING;
}

/**
 * The waiting suggestions and no other, in this site's own backups as the usage ledger is,
 * and never in an export to another site: they hold this site's content. A
 * page at a time by id. Each one's open key travels with it and is made again
 * from the row on the way in, as it is the row's own identity and not outside
 * input to trust.
 */
export const suggestionsArchiveTable: PluginArchiveTable = {
  labels: runtimeLabels([...Object.keys(ARCHIVED_SUGGESTION.shape), "openKey"]),
  keptInBackups: true,
  export: (ctx, page) =>
    pageById(
      ctx,
      suggestions,
      page,
      eq(ctx.db.table(suggestions).state, WAITING)
    ),
  import: (ctx, batch) =>
    restoreWaiting(
      ctx.db,
      parsedRows(
        "suggestions",
        ARCHIVED_SUGGESTION,
        batch.rows.filter(row => !isDecided(row))
      )
    ),
};
