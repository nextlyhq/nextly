import type { PluginAuditKindDeclaration } from "@nextlyhq/plugin-sdk";

import { microToUsd } from "./money";
import type { PriceOverride } from "./price-store";
import type { Budgets } from "./rules";

/*
 * Every kind begins with the package's slug in the activity log, as core
 * requires of a plugin's kinds (`@nextlyhq/plugin-ai` → `nextlyhq-plugin-ai`).
 */

/** The activity-log kinds a budget or price save writes. */
export const BUDGET_AUDIT_KINDS = {
  budgetsSaved: "nextlyhq-plugin-ai.budgets-saved",
  pricesSaved: "nextlyhq-plugin-ai.prices-saved",
} as const;

/**
 * The kinds a budget or price save writes, from any door, with the metadata
 * each may carry: what the budgets or prices were saved as, in US dollars,
 * and through which door (`settings`, `api`, `cli`), which the one recorder
 * adds. Core drops any key not listed.
 */
export const BUDGET_AUDIT_KIND_DECLARATIONS: PluginAuditKindDeclaration[] = [
  {
    kind: BUDGET_AUDIT_KINDS.budgetsSaved,
    type: "settings",
    label: "AI budgets saved",
    metadataKeys: ["siteUsd", "perPersonUsd", "taskBudgets", "via"],
  },
  {
    kind: BUDGET_AUDIT_KINDS.pricesSaved,
    type: "settings",
    label: "AI model prices saved",
    metadataKeys: ["prices", "via"],
  },
];

/** A limit as a row records it: dollars, or `none`. */
function limitWords(micro: number | null): string {
  return micro === null ? "none" : microToUsd(micro);
}

/**
 * What a budgets save records: the site's and each person's limit in dollars
 * (`none` where none is set), and how many tasks have a budget. The door is
 * added by the recorder.
 */
export function budgetsSavedMetadata(
  budgets: Budgets
): Record<string, string | number> {
  return {
    siteUsd: limitWords(budgets.site),
    perPersonUsd: limitWords(budgets.perPerson),
    taskBudgets: budgets.tasks.length,
  };
}

/** What a prices save records: how many models the owner priced. */
export function pricesSavedMetadata(
  overrides: readonly PriceOverride[]
): Record<string, string | number> {
  return { prices: overrides.length };
}
