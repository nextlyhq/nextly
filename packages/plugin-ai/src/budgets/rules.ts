import type { AIProviderTaskDeclaration } from "nextly/ai-contract";
import { z } from "zod";

import type { SpendScope } from "../ledger/totals";
import { AI_PLUGIN_NAME } from "../name";

import { costMicroUsd, type TokenPrice } from "./money";

/**
 * The monthly budgets the owner sets, each optional, in micro-dollars of
 * estimated cost: one for the whole site, one that applies to each person on
 * their own (the same limit for everyone), and one per task. None is set on
 * a new site.
 */
export interface Budgets {
  readonly site: number | null;
  readonly perPerson: number | null;
  readonly tasks: readonly TaskBudget[];
  /**
   * When they were last saved (ISO 8601), or null for a site that never
   * saved any: what tells one save's budget alerts from another's.
   */
  readonly savedAt: string | null;
}

/** A task's monthly budget, by the task's owner and name. */
export interface TaskBudget {
  readonly owner: string;
  readonly name: string;
  readonly limitMicroUsd: number;
}

/** A site with no budget set: what a new site has, and every run may spend. */
export const NO_BUDGETS: Budgets = {
  site: null,
  perPerson: null,
  tasks: [],
  savedAt: null,
};

/** A limit in micro-dollars: a whole number, zero (nothing may be spent) or more. */
const LIMIT = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * How a task's budget names its task, as stored and as sent: the plugin's
 * package name (at most npm's 214 characters) and the task's name. One
 * shape for both, so what may be saved is what is read back.
 */
export const TASK_NAMED: {
  readonly owner: z.ZodString;
  readonly name: z.ZodString;
} = {
  owner: z.string().min(1).max(214),
  name: z.string().min(1).max(100),
};

/** The budgets as stored in the AI settings, parsed again whenever read. */
export const STORED_BUDGETS: z.ZodType<Budgets> = z.strictObject({
  site: LIMIT.nullable(),
  perPerson: LIMIT.nullable(),
  tasks: z
    .array(z.strictObject({ ...TASK_NAMED, limitMicroUsd: LIMIT }))
    .max(500),
  // Absent from budgets saved before it was kept, which read as never saved.
  savedAt: z
    .string()
    .nullable()
    .optional()
    .transform(value => value ?? null),
});

/** A budget that applies to one run: what it is for, and its limit. */
export interface AppliedBudget {
  readonly scope: SpendScope;
  readonly limitMicroUsd: number;
}

/** What a budget is checked for: the run's person and task. */
export interface BudgetSubject {
  readonly personId: string | null;
  readonly owner: string;
  readonly name: string;
}

/**
 * The budgets that apply to a run, in the order a refusal names them: the
 * site's, the person's own (for a run made for a person; trusted server code
 * names none), and its task's.
 */
export function budgetsFor(
  budgets: Budgets,
  subject: BudgetSubject
): AppliedBudget[] {
  const applied: AppliedBudget[] = [];
  if (budgets.site !== null) {
    applied.push({ scope: { kind: "site" }, limitMicroUsd: budgets.site });
  }
  if (budgets.perPerson !== null && subject.personId !== null) {
    applied.push({
      scope: { kind: "person", personId: subject.personId },
      limitMicroUsd: budgets.perPerson,
    });
  }
  const task = budgets.tasks.find(
    each => each.owner === subject.owner && each.name === subject.name
  );
  if (task !== undefined) {
    applied.push({
      scope: { kind: "task", owner: task.owner, name: task.name },
      limitMicroUsd: task.limitMicroUsd,
    });
  }
  return applied;
}

/**
 * The first of `applied` the run's estimate would take past its limit, with
 * what it has used this month (`spends`, in the same order), or null when
 * every one has room. Past means over: a run that would use the budget to
 * the last micro-dollar may go.
 */
export function firstOverLimit(
  applied: readonly AppliedBudget[],
  spends: readonly number[],
  estimateMicroUsd: number
): { budget: AppliedBudget; spentMicroUsd: number } | null {
  for (const [index, budget] of applied.entries()) {
    const spentMicroUsd = spends[index] ?? 0;
    if (spentMicroUsd + estimateMicroUsd > budget.limitMicroUsd) {
      return { budget, spentMicroUsd };
    }
  }
  return null;
}

/**
 * The tokens a run is estimated at before it runs, when its task gives no
 * cost hint: 2,000 in (a task's instructions, the site's, and an entry's
 * declared fields come to about that for a typical post) and 1,000 out (more
 * than an alt text or a summary, about a short draft). A run of a task that
 * gives no hint is estimated on the high side for short answers, so a budget
 * near its limit refuses one a little early rather than late; the ledger
 * records what it really used.
 */
export const DEFAULT_ESTIMATE: Readonly<{
  tokensIn: number;
  tokensOut: number;
}> = { tokensIn: 2_000, tokensOut: 1_000 };

/** A task's estimate of one run, as a task may declare it. */
const COST_HINT = z.object({
  inputTokens: z.number().int().nonnegative().max(10_000_000),
  outputTokens: z.number().int().nonnegative().max(10_000_000),
});

/**
 * The tokens a run of a task is estimated at: the task's own cost hint where
 * the declaration Nextly hands the run carries one, else
 * {@link DEFAULT_ESTIMATE}. The declaration this version of Nextly hands over
 * leaves a task's `costHint` out, so until one that carries it, every run is
 * estimated at the default. A hint that doesn't parse is ignored for the
 * default, as one a task never gave.
 */
export function estimatedTokens(
  declaration: AIProviderTaskDeclaration | object | undefined
): { tokensIn: number; tokensOut: number } {
  if (declaration === undefined || !("costHint" in declaration)) {
    return DEFAULT_ESTIMATE;
  }
  const hint = COST_HINT.safeParse(declaration.costHint);
  return hint.success
    ? { tokensIn: hint.data.inputTokens, tokensOut: hint.data.outputTokens }
    : DEFAULT_ESTIMATE;
}

/** What a run is estimated to cost at each price it may be charged at: the dearest. */
export function estimateMicroUsd(
  tokens: { tokensIn: number; tokensOut: number },
  prices: readonly TokenPrice[]
): number {
  return Math.max(
    0,
    ...prices.map(price =>
      costMicroUsd(tokens.tokensIn, tokens.tokensOut, price)
    )
  );
}

/**
 * The task "Test my key" runs to check a provider's key: it runs whatever the
 * budgets say, since a key that can't be tested can't be fixed, and is
 * recorded in the ledger like any other run.
 */
export const TEST_MY_KEY_TASK: Readonly<{ owner: string; name: string }> = {
  owner: AI_PLUGIN_NAME,
  name: "test",
};

/** Whether a run is of "Test my key"'s task, which no budget holds back. */
export function isTestMyKey(task: { owner: string; name: string }): boolean {
  return (
    task.owner === TEST_MY_KEY_TASK.owner && task.name === TEST_MY_KEY_TASK.name
  );
}

/** The marks the owner is told of as a budget is used: 80% and 100% of its limit. */
export const BUDGET_MARKS = [80, 100] as const;
/** One of {@link BUDGET_MARKS}. */
export type BudgetMark = (typeof BUDGET_MARKS)[number];

/**
 * The marks `spentMicroUsd` has reached of `limitMicroUsd`. Nothing spent
 * reaches none, even of a limit of zero. Worked in BigInt, so a large
 * limit's percentage stays exact.
 */
export function marksReached(
  spentMicroUsd: number,
  limitMicroUsd: number
): BudgetMark[] {
  if (spentMicroUsd <= 0) return [];
  return BUDGET_MARKS.filter(
    mark => BigInt(spentMicroUsd) * 100n >= BigInt(limitMicroUsd) * BigInt(mark)
  );
}

/** How much of a limit is used, as a whole percentage rounded down. */
export function percentUsed(
  spentMicroUsd: number,
  limitMicroUsd: number
): number {
  if (limitMicroUsd === 0) return spentMicroUsd > 0 ? 100 : 0;
  return Number((BigInt(spentMicroUsd) * 100n) / BigInt(limitMicroUsd));
}
