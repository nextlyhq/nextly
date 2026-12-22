import {
  AI_MODEL_ROLES,
  type AIModelRole,
  type AISettingsBudget,
  type AISettingsRole,
  type AISettingsSummary,
} from "nextly/ai-contract";

import { budgetStatuses, budgetsInMonth } from "../../budgets/status";
import { budgetsToReplace } from "../../budgets/store";
import { monthOf } from "../../ledger/month";
import { monthSpends } from "../../ledger/spend";
import { proposedModels } from "../../roles/models";
import { resolveRoles } from "../../roles/resolve";
import { readTestedModels } from "../../roles/tested";
import type { AIRuntime } from "../../runtime";

import type { SettingsSite } from "./started";

/**
 * Each role's model as the summary shows it: provider, model, where it was
 * set and its fallback, from the same resolution runs and the AI settings
 * use.
 */
async function rolesOf(
  runtime: AIRuntime,
  site: SettingsSite
): Promise<Record<AIModelRole, AISettingsRole | null>> {
  const resolved = resolveRoles(
    runtime.options,
    await site.roles.stored(),
    await readTestedModels(site.db)
  );
  const roles = {} as Record<AIModelRole, AISettingsRole | null>;
  for (const role of AI_MODEL_ROLES) {
    const one = resolved[role];
    roles[role] =
      one === undefined
        ? null
        : {
            provider: one.provider,
            model: one.model,
            setIn: one.setIn,
            fallback:
              one.fallback === undefined
                ? null
                : {
                    provider: one.fallback.provider,
                    model: one.fallback.model,
                  },
          };
  }
  return roles;
}

/**
 * The monthly budgets and what `month` used of each: the site's and each
 * task's from the spend counters, and the per-person one with no single
 * figure, since each person uses it on their own. A budgets row edited by
 * hand into another shape reads as none here, as a save would replace it.
 */
async function budgetsOf(
  site: SettingsSite,
  month: string
): Promise<AISettingsBudget[]> {
  const budgets = await budgetsToReplace(site.db);
  const statuses = await budgetStatuses(
    site.db,
    month,
    budgetsInMonth(budgets, [])
  );
  const shown: AISettingsBudget[] = statuses.map(status => {
    const scope = status.budget.scope;
    return {
      scope: scope.kind === "task" ? "task" : "site",
      task:
        scope.kind === "task" ? { owner: scope.owner, name: scope.name } : null,
      limitMicroUsd: status.budget.limitMicroUsd,
      usedMicroUsd: status.usedMicroUsd,
    };
  });
  if (budgets.perPerson !== null) {
    shown.splice(budgets.site === null ? 0 : 1, 0, {
      scope: "per-person",
      task: null,
      limitMicroUsd: budgets.perPerson,
      usedMicroUsd: null,
    });
  }
  return shown;
}

/**
 * The AI settings in summary: each provider and where its key comes from
 * (never any part of the key), the model proposed for each role, each role's
 * model, whether keys may be saved, the budgets and this month's spend. Read
 * from the config and the plugin's own records: nothing is sent to a
 * provider and nothing is spent.
 */
export async function settingsSummary(
  runtime: AIRuntime,
  site: SettingsSite,
  now: Date = new Date()
): Promise<AISettingsSummary> {
  const month = monthOf(now);
  const keys = await site.keys.views();
  const [spent] = await monthSpends(site.db, month, [{ kind: "site" }]);
  return {
    providers: runtime.options.providers.map(provider => {
      const key = keys.find(view => view.provider === provider.id);
      return {
        id: provider.id,
        kind: provider.kind,
        // Where it comes from and the variable's name, never the key.
        key: key?.source ?? "none",
        variable: key?.variable ?? null,
        proposed: proposedModels(provider.kind),
      };
    }),
    roles: await rolesOf(runtime, site),
    storedKeys: runtime.options.storedKeys,
    budgets: await budgetsOf(site, month),
    month,
    spentMicroUsd: spent ?? 0,
  };
}
