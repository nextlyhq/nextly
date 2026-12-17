import { NextlyError, type PluginArchiveTable } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { pageById } from "../ledger/archive";
import { settings } from "../schema/tables";

import { PRICES_KEY, STORED_PRICES } from "./price-store";
import { STORED_BUDGETS } from "./rules";
import { BUDGETS_KEY } from "./store";

/**
 * How the AI settings table goes into an archive: its budgets and model
 * prices only, row by row by their key, in this site's own backups, so a
 * restore brings back the limits it spent under and the prices its costs
 * were estimated at. An export to another site carries neither: that site's
 * budgets are its owner's to set, and its prices are for its own providers.
 * The other rows (role mappings, the never-send list) carry no label here,
 * so an archive leaves them out and says so, as it did before.
 */

/** The rows carried, each with how its value is checked as it is read back. */
const CARRIED: Readonly<Record<string, z.ZodType>> = {
  [BUDGETS_KEY]: STORED_BUDGETS,
  [PRICES_KEY]: STORED_PRICES,
};

/** Whether `key` names a carried row. */
function isCarried(key: unknown): key is string {
  return typeof key === "string" && Object.hasOwn(CARRIED, key);
}

/** A carried row as an archive holds it, read as any outside input. */
const ARCHIVED_SETTING = z.object({
  key: z.string().min(1).max(100),
  value: z.unknown(),
  updatedBy: z.string().max(36).nullable().optional(),
});

/** The settings table, as the archive takes it. */
export const settingsArchiveTable: PluginArchiveTable = {
  // No column carries a label of its own: each row is labelled by its key.
  labels: {},
  rows: {
    decidedBy: "key",
    labelFor: value =>
      isCarried(value) ? { label: "runtime", keptInBackups: true } : undefined,
  },
  export: (ctx, page) => pageById(ctx, settings, page),
  // Each carried row is checked as its reader checks it, then written under
  // its key: replaced where the key is here, added where it isn't, so a
  // batch handed twice writes what it wrote once. A row of another key isn't
  // one an archive carries, and is left alone.
  import: async (ctx, batch) => {
    const table = ctx.db.table(settings);
    for (const raw of batch.rows) {
      const row = ARCHIVED_SETTING.safeParse(raw);
      if (!row.success || !isCarried(row.data.key)) continue;
      const shape = CARRIED[row.data.key];
      if (shape === undefined || !shape.safeParse(row.data.value).success) {
        throw NextlyError.invalidInput({
          message: `The AI settings' "${row.data.key}" in the archive isn't one the package can restore.`,
          logContext: {
            reason: "ai-archive-setting-invalid",
            key: row.data.key,
          },
        });
      }
      const values = {
        key: row.data.key,
        value: row.data.value,
        updatedBy: row.data.updatedBy ?? null,
      };
      const here = await ctx.db
        .select(settings)
        .where(eq(table.key, values.key))
        .first();
      if (here === null) {
        await ctx.db.insert(settings, values);
      } else {
        await ctx.db.update(settings, values).where(eq(table.key, values.key));
      }
    }
  },
};
