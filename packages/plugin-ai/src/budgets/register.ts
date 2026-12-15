import type { FolderRegister } from "../plugin-builder";

import { budgetNoticeKind } from "./notices";
import { budgetRoutes } from "./routes";

/**
 * Spending limits for the site, a person and a task, checked before a run,
 * and the price list their estimates are made with. Adds the budgets' and
 * prices' routes, and the Inbox alert the owner is told with when a budget
 * reaches 80% and 100% of its limit in a month.
 */
export const registerBudgets: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: budgetRoutes(runtime),
    notices: [budgetNoticeKind(runtime)],
  });
};
