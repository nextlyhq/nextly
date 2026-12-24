import {
  AI_TASK_OWNER_MAX_LENGTH,
  type AIProviderTaskDeclaration,
} from "nextly/ai-contract";
import { z } from "zod";

import type { SpendScope } from "../ledger/totals";
import { TASK_NAME } from "../task-name";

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
   * When the site's limit was last set (ISO 8601), and the per-person one:
   * null where none is set, or where it was set before this was kept. A
   * budget's alerts carry it, so a save that changes that limit reports
   * them anew and one that leaves it alone doesn't touch them.
   */
  readonly siteSetAt: string | null;
  readonly perPersonSetAt: string | null;
}

/** A task's monthly budget, by the task's owner and name. */
export interface TaskBudget {
  readonly owner: string;
  readonly name: string;
  readonly limitMicroUsd: number;
  /** When its limit was last set (ISO 8601), as {@link Budgets.siteSetAt}. */
  readonly limitSetAt: string | null;
}

/** A site with no budget set: what a new site has, and every run may spend. */
export const NO_BUDGETS: Budgets = {
  site: null,
  perPerson: null,
  tasks: [],
  siteSetAt: null,
  perPersonSetAt: null,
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
  readonly name: z.ZodType<string>;
} = {
  // Core's one rule for a task owner's name, which its status reads with.
  owner: z.string().min(1).max(AI_TASK_OWNER_MAX_LENGTH),
  name: TASK_NAME,
};

/**
 * When a limit was set, as stored: absent from budgets saved before it was
 * kept, which read as not known (null).
 */
const SET_AT = z
  .string()
  .nullable()
  .optional()
  .transform(value => value ?? null);

/**
 * The budgets as stored in the AI settings, parsed again whenever read. A
 * `savedAt`, which budgets saved by an earlier build of this version carry
 * in place of each limit's own time, is read and left out.
 */
export const STORED_BUDGETS: z.ZodType<Budgets> = z
  .strictObject({
    site: LIMIT.nullable(),
    perPerson: LIMIT.nullable(),
    tasks: z
      .array(
        z.strictObject({
          ...TASK_NAMED,
          limitMicroUsd: LIMIT,
          limitSetAt: SET_AT,
        })
      )
      .max(500),
    siteSetAt: SET_AT,
    perPersonSetAt: SET_AT,
    savedAt: z.string().nullable().optional(),
  })
  .transform(({ savedAt: _left, ...budgets }) => budgets);

/** A budget that applies to one run: what it is for, its limit, and when that was set. */
export interface AppliedBudget {
  readonly scope: SpendScope;
  readonly limitMicroUsd: number;
  readonly limitSetAt: string | null;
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
    applied.push({
      scope: { kind: "site" },
      limitMicroUsd: budgets.site,
      limitSetAt: budgets.siteSetAt,
    });
  }
  if (budgets.perPerson !== null && subject.personId !== null) {
    applied.push({
      scope: { kind: "person", personId: subject.personId },
      limitMicroUsd: budgets.perPerson,
      limitSetAt: budgets.perPersonSetAt,
    });
  }
  const task = budgets.tasks.find(
    each => each.owner === subject.owner && each.name === subject.name
  );
  if (task !== undefined) {
    applied.push({
      scope: { kind: "task", owner: task.owner, name: task.name },
      limitMicroUsd: task.limitMicroUsd,
      limitSetAt: task.limitSetAt,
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

/** Characters a token is estimated at before anything is sent: the usual rule for English text. */
const CHARACTERS_PER_TOKEN = 4;

/**
 * The tokens `texts` are estimated at before they are sent: one for every
 * four characters, rounded up. The one rule for text whose size is known
 * ahead: an embedding's texts, and a run's request once its content is
 * gathered. The ledger records the tokens the provider reports.
 */
export function tokensOfTexts(texts: readonly string[]): number {
  const characters = texts.reduce((sum, text) => sum + text.length, 0);
  return Math.ceil(characters / CHARACTERS_PER_TOKEN);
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
