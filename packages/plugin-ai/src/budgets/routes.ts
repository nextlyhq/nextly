import {
  respondDoc,
  respondMutation,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";

import { changeBy, jsonBody, MANAGE_AI_SETTINGS } from "../keys/routes";
import { monthOf } from "../ledger/month";
import { personIdsOf } from "../ledger/spend";
import { ledgerOf } from "../ledger/started";
import type { AIRuntime } from "../runtime";

import { alertBudgetsSaved } from "./notices";
import {
  priceOverrideView,
  readPriceOverrides,
  savePriceOverrides,
} from "./price-store";
import { PRICE_LIST } from "./prices";
import { budgetsView, readBudgets, saveBudgets } from "./store";

/** The answers of these routes are the settings', for those who manage them. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/**
 * The budgets' and prices' routes, each asking for "Manage AI settings" in
 * the route itself:
 *
 * - `GET`/`PUT /budgets`: the monthly budgets, each in US dollars of
 *   estimated cost, or null for none: the site's, the one each person has,
 *   and each task's. A save replaces them all, and brings this month's
 *   budget alerts in line with the new limits.
 * - `GET`/`PUT /prices`: the dated price list the package ships, and the
 *   prices the owner sets per provider and model, in US dollars per million
 *   tokens, which win over the list's (0 for a model run locally).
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
        const before = await readBudgets(ctx.db);
        const after = await saveBudgets(
          ctx.db,
          body,
          changeBy(ctx, req).actorUserId,
          before
        );
        const ledger = ledgerOf(runtime);
        if (ledger !== undefined) {
          const month = monthOf(new Date());
          // The people who used AI this month, from their spend counters:
          // the only ones a per-person budget can have alerts for.
          await alertBudgetsSaved(
            ledger,
            runtime,
            month,
            before,
            after,
            await personIdsOf(ctx.db, month)
          );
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
        const overrides = await savePriceOverrides(
          ctx.db,
          await jsonBody(req),
          changeBy(ctx, req).actorUserId
        );
        return respondMutation("The AI model prices are saved.", {
          overrides: overrides.map(priceOverrideView),
        });
      },
    },
  ];
}
