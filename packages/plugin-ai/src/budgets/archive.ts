import { NextlyError, type PluginArchiveTable } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { pageById } from "../ledger/archive";
import { NEVER_SEND_LIST } from "../pipeline/never-send";
import { NEVER_SEND_KEY } from "../pipeline/never-send-store";
import { ROLE_MAPPING, ROLE_SETTING_KEYS } from "../roles/store";
import { settings } from "../schema/tables";

import { PRICES_KEY, STORED_PRICES } from "./price-store";
import { STORED_BUDGETS } from "./rules";
import { BUDGETS_KEY } from "./store";

/**
 * How the AI settings table goes into an archive, row by row by its key.
 * This site's own backups carry every row the package keeps there, so a
 * restore brings back the limits it spent under, the prices its costs were
 * estimated at, the model each role is mapped to, and the fields never sent
 * to a model, which a restore must not lose: without it, content the owner
 * barred could reach a model.
 *
 * An export to another site carries the never-send list, which names
 * collections and fields by slug and guards their content, and that content
 * travels in the same export: left behind, the other site could send it.
 * It doesn't carry the budgets, the prices or the role mappings: that
 * site's limits are its owner's to set, and the prices and roles name its
 * own providers.
 */

/** A row only this site's backups carry, and an export never does. */
const BACKUPS_ONLY = { label: "runtime", keptInBackups: true } as const;

/** The rows carried: how each value is checked as its reader checks it, and its label. */
const CARRIED: Readonly<
  Record<
    string,
    {
      readonly shape: z.ZodType;
      readonly label: typeof BACKUPS_ONLY | "settings";
    }
  >
> = {
  [BUDGETS_KEY]: { shape: STORED_BUDGETS, label: BACKUPS_ONLY },
  [PRICES_KEY]: { shape: STORED_PRICES, label: BACKUPS_ONLY },
  ...Object.fromEntries(
    ROLE_SETTING_KEYS.map(key => [
      key,
      { shape: ROLE_MAPPING, label: BACKUPS_ONLY },
    ])
  ),
  [NEVER_SEND_KEY]: { shape: NEVER_SEND_LIST, label: "settings" },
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
    labelFor: value => (isCarried(value) ? CARRIED[value]?.label : undefined),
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
      const shape = CARRIED[row.data.key]?.shape;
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
