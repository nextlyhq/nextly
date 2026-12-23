import {
  respondDoc,
  respondMutation,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";

import { changeBy, jsonBody, MANAGE_AI_SETTINGS } from "../keys/routes";
import { monthOf } from "../ledger/month";
import { ledgerOf } from "../ledger/started";
import type { AIRuntime } from "../runtime";

import {
  BUDGET_AUDIT_KINDS,
  budgetsSavedMetadata,
  pricesSavedMetadata,
} from "./audit";
import { alertBudgetsSaved } from "./notices";
import {
  priceOverrideView,
  readPriceOverrides,
  savePriceOverrides,
} from "./price-store";
import { PRICE_LIST } from "./prices";
import {
  budgetsToReplace,
  budgetsView,
  readBudgets,
  saveBudgets,
} from "./store";

/** The answers of these routes are the settings', for those who manage them. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/**
 * The budgets' and prices' routes, each asking for "Manage AI settings" in
 * the route itself:
 *
 * - `GET`/`PUT /budgets`: the monthly budgets, each in US dollars of
 *   estimated cost, or null for none: the site's, the one each person has,
 *   and each task's. A save replaces them all, is recorded in the activity
 *   log, and brings this month's budget alerts in line with the new limits.
 * - `GET`/`PUT /prices`: the dated price list the package ships, and the
 *   prices the owner sets per provider and model, in US dollars per million
 *   tokens, which win over the list's (0 for a model run locally). A save
 *   is recorded in the activity log.
 */
export function budgetRoutes(runtime: AIRuntime): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/budgets",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (_req, ctx) =>
        respondDoc(budgetsView(await readBudgets(ctx.db)), PRIVATE),
    },
    {
      method: "PUT",
      path: "/budgets",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const body = await jsonBody(req);
        // Readable or not: a save is how unreadable budgets are mended.
        const before = await budgetsToReplace(ctx.db);
        const after = await saveBudgets(
          ctx.db,
          body,
          changeBy(ctx, req).actorUserId,
          before
        );
        // Who saved them and what to, as the keys' and roles' changes are
        // recorded: written once the save stands.
        const by = changeBy(ctx, req);
        await ctx.audit?.write({
          kind: BUDGET_AUDIT_KINDS.budgetsSaved,
          actorUserId: by.actorUserId,
          request: req,
          metadata: budgetsSavedMetadata(after, by.via),
        });
        const ledger = ledgerOf(runtime);
        if (ledger !== undefined) {
          const month = monthOf(new Date());
          // Best-effort: the save stands whatever its alerts' catch-up meets.
          await alertBudgetsSaved(ledger, runtime, month, before, after);
        }
        return respondMutation("The AI budgets are saved.", budgetsView(after));
      },
    },
    {
      method: "GET",
      path: "/prices",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (_req, ctx) =>
        respondDoc(
          {
            list: PRICE_LIST,
            overrides: (await readPriceOverrides(ctx.db)).map(
              priceOverrideView
            ),
          },
          PRIVATE
        ),
    },
    {
      method: "PUT",
      path: "/prices",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const by = changeBy(ctx, req);
        const overrides = await savePriceOverrides(
          ctx.db,
          await jsonBody(req),
          by.actorUserId
        );
        await ctx.audit?.write({
          kind: BUDGET_AUDIT_KINDS.pricesSaved,
          actorUserId: by.actorUserId,
          request: req,
          metadata: pricesSavedMetadata(overrides, by.via),
        });
        return respondMutation("The AI model prices are saved.", {
          overrides: overrides.map(priceOverrideView),
        });
      },
    },
  ];
}
