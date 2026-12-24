/**
 * Saving the budgets and the prices, the one path every door takes: the
 * admin's routes and the command line's `ai budgets set` alike. The save,
 * then its activity row through the one recorder, written once the save
 * stands.
 *
 * @module budgets/save
 */
import type { PluginAuditApi, PluginContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";
import {
  recordSettingsChange,
  type SettingsChangeBy,
} from "../settings/activity";

import {
  BUDGET_AUDIT_KINDS,
  budgetsSavedMetadata,
  pricesSavedMetadata,
} from "./audit";
import { savePriceOverrides, type PriceOverride } from "./price-store";
import { NO_BUDGETS, type Budgets } from "./rules";
import { BUDGETS_KEY, budgetsToReplace, saveBudgets } from "./store";

/** What the saves reach: the plugin's database and its activity log. */
export interface SettingsSaveDeps {
  readonly db: PluginContext["db"];
  readonly audit: () => PluginAuditApi | undefined;
}

/**
 * Makes sure the budgets row exists, holding no budgets where there was
 * none (which reads as none set, as before), so a save can lock it.
 */
async function ensureBudgetsRow(db: PluginContext["db"]): Promise<void> {
  const table = db.table(settings);
  const row = await db
    .select(settings)
    .where(eq(table.key, BUDGETS_KEY))
    .first();
  if (row !== null) return;
  try {
    await db.insert(settings, {
      key: BUDGETS_KEY,
      value: NO_BUDGETS,
      updatedBy: null,
    });
  } catch {
    // Another save made it first: there is a row to lock either way.
  }
}

/**
 * Saves the budgets `next` makes of the ones stored (read and written in one
 * transaction, the row locked at the read, so two saves at once each keep
 * what the other set), then records the save once. Answers the budgets
 * before and after, for the month's alerts.
 */
export async function saveBudgetsBy(
  deps: SettingsSaveDeps,
  next: (stored: Budgets) => unknown,
  by: SettingsChangeBy
): Promise<{ before: Budgets; after: Budgets }> {
  // The row exists before it is locked: a lock on a row that isn't there
  // locks nothing, and two first saves would each write over the other.
  await ensureBudgetsRow(deps.db);
  const saved = await deps.db.transaction(async tx => {
    await tx
      .select(settings)
      .where(eq(tx.table(settings).key, BUDGETS_KEY))
      .lock("update")
      .first();
    // Readable or not: a save is how unreadable budgets are mended.
    const before = await budgetsToReplace(tx);
    const after = await saveBudgets(tx, next(before), by.actorUserId, before);
    return { before, after };
  });
  await recordSettingsChange(
    deps.audit(),
    BUDGET_AUDIT_KINDS.budgetsSaved,
    by,
    budgetsSavedMetadata(saved.after)
  );
  return saved;
}

/** Saves the owner's prices sent in `body`, replacing the last, then records the save once. */
export async function savePricesBy(
  deps: SettingsSaveDeps,
  body: unknown,
  by: SettingsChangeBy
): Promise<PriceOverride[]> {
  const overrides = await savePriceOverrides(deps.db, body, by.actorUserId);
  await recordSettingsChange(
    deps.audit(),
    BUDGET_AUDIT_KINDS.pricesSaved,
    by,
    pricesSavedMetadata(overrides)
  );
  return overrides;
}
