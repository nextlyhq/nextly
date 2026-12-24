import {
  NextlyError,
  respondList,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { budgetsInMonth, budgetStatuses } from "../budgets/status";
import { readBudgets } from "../budgets/store";
import { MANAGE_AI_SETTINGS } from "../keys/routes";

import { usageCsv } from "./csv";
import { MONTH, monthOf } from "./month";
import { monthTotals, type UsageTotals } from "./totals";

/** What the usage routes are asked: a month, the current one by default. */
const USAGE_QUERY = z.strictObject({
  month: z.string().regex(MONTH).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  // One grouping's lines alone, paged and counted alone; every grouping, one
  // after another, when left out.
  by: z.enum(["task", "person", "model", "provider"]).optional(),
});

/** The note every usage answer carries: its amounts are estimates. */
const ESTIMATED =
  "Every cost is estimated, in micro-dollars, from the price list the package ships or a price set in the AI settings; a run whose model has no price counts as nothing. A provider's own bill is the real cost.";

/** A request's query, parsed, or refused naming what it takes. */
function usageQuery(req: Request): z.infer<typeof USAGE_QUERY> {
  const parsed = USAGE_QUERY.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        "Ask for a month as ?month=YYYY-MM (the current month when left out), with ?by=task, person, model or provider for one grouping, and ?page= and ?limit= (at most 500) to page through the totals.",
      logContext: { reason: "ai-usage-query-invalid" },
    });
  }
  return parsed.data;
}

/** One line of the usage answer: what one task, person, model or provider used. */
type UsageLine = UsageTotals &
  (
    | { by: "task"; taskOwner: string; taskName: string }
    | { by: "person"; personId: string | null }
    | { by: "model"; provider: string | null; model: string | null }
    | { by: "provider"; provider: string | null }
  );

/**
 * The usage routes, each asking for "Manage AI settings" in the route itself:
 *
 * - `GET /usage?month=YYYY-MM`: a month's usage (the current UTC month when
 *   none is given), as lines by task, by person, by model and by provider,
 *   paged, with the month's whole and, for the current month, each budget's
 *   use (its limit, what is used, the percentage, and the marks reached) in
 *   `meta`. Every cost is an estimate, and its field says so.
 * - `GET /usage/csv?month=YYYY-MM`: the month's ledger rows, and any monthly
 *   totals older rows were rolled into, as a CSV download.
 */
export function usageRoutes(): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/usage",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const query = usageQuery(req);
        const current = monthOf(new Date());
        const month = query.month ?? current;
        const totals = await monthTotals(ctx.db, month);
        const every: UsageLine[] = [
          ...totals.byTask.map(line => ({ by: "task" as const, ...line })),
          ...totals.byPerson.map(line => ({ by: "person" as const, ...line })),
          ...totals.byModel.map(line => ({ by: "model" as const, ...line })),
          ...totals.byProvider.map(line => ({
            by: "provider" as const,
            ...line,
          })),
        ];
        const lines =
          query.by === undefined
            ? every
            : every.filter(line => line.by === query.by);
        // Budgets are this month's: a limit set today says nothing of a
        // month that has ended.
        const statuses =
          month === current
            ? await budgetStatuses(
                ctx.db,
                month,
                budgetsInMonth(
                  await readBudgets(ctx.db),
                  totals.byPerson.flatMap(line =>
                    line.personId === null ? [] : [line.personId]
                  )
                )
              )
            : null;
        const start = (query.page - 1) * query.limit;
        const totalPages = Math.max(1, Math.ceil(lines.length / query.limit));
        const meta = {
          total: lines.length,
          page: query.page,
          limit: query.limit,
          totalPages,
          hasNext: query.page < totalPages,
          hasPrev: query.page > 1,
          month,
          monthTotal: totals.total,
          budgets:
            statuses?.map(status => ({
              budget: status.budget.scope.kind,
              ...(status.budget.scope.kind === "person"
                ? { personId: status.budget.scope.personId }
                : {}),
              ...(status.budget.scope.kind === "task"
                ? {
                    taskOwner: status.budget.scope.owner,
                    taskName: status.budget.scope.name,
                  }
                : {}),
              limitMicroUsd: status.budget.limitMicroUsd,
              estimatedUsedMicroUsd: status.usedMicroUsd,
              percent: status.percent,
              marksReached: status.marksReached,
            })) ?? null,
          note: ESTIMATED,
        };
        return respondList(lines.slice(start, start + query.limit), meta, {
          headers: { "Cache-Control": "private, no-store" },
        });
      },
    },
    {
      method: "GET",
      path: "/usage/csv",
      requiredPermission: MANAGE_AI_SETTINGS,
      // Nothing awaited here: the download is read a page at a time as it is
      // streamed, after the handler has answered.
      handler: (req, ctx) => {
        const month = usageQuery(req).month ?? monthOf(new Date());
        return new Response(usageCsv(ctx.db, month), {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="ai-usage-${month}.csv"`,
            "Cache-Control": "private, no-store",
          },
        });
      },
    },
  ];
}
