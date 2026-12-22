/**
 * What the Usage page works out from its routes' answers, apart from how it
 * draws it: a task's name, the site budget's notice, each breakdown line's
 * name, the budgets as their route takes them, the tasks a budget can be set
 * for, and the price table's rows.
 *
 * @module admin/client/usage-model
 */
import { periodOn } from "../../budgets/price-period";
import {
  AI_PACKAGE,
  type BudgetsAnswer,
  type BudgetUse,
  type ListedPricePeriod,
  type PriceOverrideView,
  type PricesAnswer,
  type SettingsProvider,
  type SettingsStatus,
  type UsageLine,
} from "../contract";

import type { BudgetTask } from "./UsageDialogs";
import { monthBefore, monthOnly, nextMonthStart, usd } from "./words";

/** How many earlier months the month list offers, beside this one. */
const EARLIER_MONTHS = 12;

/** This month and the twelve before it, newest first, as the month list offers them. */
export function monthsOffered(thisMonth: string): string[] {
  return Array.from({ length: EARLIER_MONTHS + 1 }, (_, back) =>
    monthBefore(thisMonth, back)
  );
}

/** A task as the page names it: the key test by its own name, others by theirs. */
export function taskLabel(owner: string, name: string): string {
  if (owner === AI_PACKAGE && name === "test") return "Test my key";
  const words = name.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The notice for this month's site budget, at its highest mark reached, or null below 80%. */
export function budgetNotice(
  use: BudgetUse | undefined,
  month: string
): { mark: 80 | 100; text: string } | null {
  if (use === undefined) return null;
  const name = monthOnly(month);
  const used = `${usd(use.estimatedUsedMicroUsd)} of ${usd(use.limitMicroUsd)}`;
  const reopens = nextMonthStart(month);
  if (use.marksReached.includes(100)) {
    return {
      mark: 100,
      text: `${name}’s site budget is used up: ${used}. AI runs are refused until ${reopens}, or until the budget is raised. Test my key counts against the budget too, so it’s refused until then.`,
    };
  }
  if (use.marksReached.includes(80)) {
    return {
      mark: 80,
      text: `80% of ${name}’s site budget is used: ${used}. At ${usd(use.limitMicroUsd)}, AI runs stop until ${reopens}.`,
    };
  }
  return null;
}

/** What one breakdown line is named, and its second line. */
export function lineName(
  line: UsageLine,
  people: Readonly<Record<string, string | null>>,
  nameOf: (provider: string) => string
): { name: string; sub: string | null } {
  switch (line.by) {
    case "task":
      return {
        name: taskLabel(line.taskOwner, line.taskName),
        sub: line.taskOwner,
      };
    case "person":
      return { name: personName(line.personId, people), sub: null };
    case "model":
      return {
        name: line.model ?? "No model",
        sub: line.provider === null ? null : nameOf(line.provider),
      };
    case "provider":
      return {
        name: line.provider === null ? "No provider" : nameOf(line.provider),
        sub: null,
      };
  }
}

/** A person as the breakdown names them: their name, or the site's own code for none. */
function personName(
  id: string | null,
  people: Readonly<Record<string, string | null>>
): string {
  if (id === null) return "Site code";
  return people[id] ?? "Unnamed person";
}

/** The budgets as the budgets route takes them. */
export interface BudgetsBody {
  site: string | null;
  perPerson: string | null;
  tasks: { owner: string; name: string; limitUsd: string }[];
}

/** Which budget a save changes. */
export type BudgetChange =
  | { readonly kind: "site" | "person"; readonly amount: string | null }
  | {
      readonly kind: "task";
      readonly task: Pick<BudgetTask, "owner" | "name">;
      readonly amount: string | null;
    };

/**
 * The whole set of budgets with one changed, as the route that replaces them
 * all takes it: the others as they were answered.
 */
export function budgetsWith(
  budgets: BudgetsAnswer,
  change: BudgetChange
): BudgetsBody {
  const body: BudgetsBody = {
    site: budgets.site?.limitUsd ?? null,
    perPerson: budgets.perPerson?.limitUsd ?? null,
    tasks: budgets.tasks.map(({ owner, name, limitUsd }) => ({
      owner,
      name,
      limitUsd,
    })),
  };
  if (change.kind === "site") body.site = change.amount;
  if (change.kind === "person") body.perPerson = change.amount;
  if (change.kind === "task") {
    const { owner, name } = change.task;
    body.tasks = body.tasks.filter(
      each => !(each.owner === owner && each.name === name)
    );
    if (change.amount !== null) {
      body.tasks.push({ owner, name, limitUsd: change.amount });
    }
  }
  return body;
}

/**
 * The tasks a budget can be set for: those this month's usage names, those
 * with a budget already, and Test my key, each once.
 */
export function budgetTasks(
  lines: readonly UsageLine[],
  budgets: BudgetsAnswer | undefined
): BudgetTask[] {
  const named = [
    ...lines.flatMap(line =>
      line.by === "task" ? [{ owner: line.taskOwner, name: line.taskName }] : []
    ),
    ...(budgets?.tasks ?? []),
    { owner: AI_PACKAGE, name: "test" },
  ];
  const byKey = new Map<string, BudgetTask>();
  for (const { owner, name } of named) {
    byKey.set(JSON.stringify([owner, name]), {
      owner,
      name,
      label: taskLabel(owner, name),
    });
  }
  return [...byKey.values()];
}

/** One row of the price table. */
export interface PriceRow {
  readonly provider: string;
  readonly model: string;
  /** The listed price in effect today, as billing reads it, where the list names the model. */
  readonly listed: ListedPricePeriod | undefined;
  /** The owner's own price, where one is set. */
  readonly own: PriceOverrideView | undefined;
}

/**
 * The price table: each configured provider's listed models with the owner's
 * price where set, then the owner's prices for models the list lacks, then
 * the models a role runs on (its fallback's too) that neither prices, so the
 * first price of a model the list doesn't know can be set.
 */
export function priceRows(
  providers: readonly Pick<SettingsProvider, "id" | "kind">[],
  prices: PricesAnswer | undefined,
  roles?: SettingsStatus["roles"]
): PriceRow[] {
  const overrides = prices?.overrides ?? [];
  const ownFor = (provider: string, model: string) =>
    overrides.find(each => each.provider === provider && each.model === model);
  const today = new Date().toISOString().slice(0, 10);
  const priced = providers.flatMap(provider => {
    const models = prices?.list[provider.kind]?.models ?? {};
    const listed = Object.entries(models).map(([model, periods]) => ({
      provider: provider.id,
      model,
      listed: periodOn(periods, today) ?? undefined,
      own: ownFor(provider.id, model),
    }));
    const unlisted = overrides
      .filter(
        each =>
          each.provider === provider.id && !Object.hasOwn(models, each.model)
      )
      .map(each => ({
        provider: each.provider,
        model: each.model,
        listed: undefined,
        own: each,
      }));
    return [...listed, ...unlisted];
  });
  return [...priced, ...unpricedRoleModels(providers, priced, roles)];
}

/** The models the roles run on, of configured providers, that no row prices yet. */
function unpricedRoleModels(
  providers: readonly Pick<SettingsProvider, "id">[],
  priced: readonly PriceRow[],
  roles: SettingsStatus["roles"] | undefined
): PriceRow[] {
  const known = new Set(providers.map(provider => provider.id));
  const seen = new Set(
    priced.map(row => JSON.stringify([row.provider, row.model]))
  );
  const rows: PriceRow[] = [];
  for (const role of Object.values(roles ?? {})) {
    if (role === null || role === undefined) continue;
    for (const target of [role, role.fallback]) {
      if (target === undefined || !known.has(target.provider)) continue;
      const key = JSON.stringify([target.provider, target.model]);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        provider: target.provider,
        model: target.model,
        listed: undefined,
        own: undefined,
      });
    }
  }
  return rows;
}
