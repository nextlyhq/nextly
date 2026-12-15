import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { microToUsd, usdToMicro } from "./money";
import { NO_BUDGETS, STORED_BUDGETS, type Budgets } from "./rules";
import { readSetting, writeSetting } from "./settings-row";

/** The settings row the budgets are saved under. */
const BUDGETS_KEY = "budgets";

/**
 * The budgets saved in the AI settings; none on a site that never saved any.
 * Budgets that no longer parse (edited by hand) are refused rather than read
 * as none, since a run would then spend past limits the owner set.
 */
export async function readBudgets(db: PluginContext["db"]): Promise<Budgets> {
  const saved = await readSetting(db, BUDGETS_KEY);
  if (saved === undefined) return NO_BUDGETS;
  const parsed = STORED_BUDGETS.safeParse(saved);
  if (!parsed.success) {
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "The AI budgets can't be read, so no AI task was run. Save the budgets again in the AI settings.",
      logContext: { reason: "ai-budgets-unreadable" },
    });
  }
  return parsed.data;
}

/**
 * A dollar amount as a person sends it: a number (`50`, `12.5`) or decimal
 * text (`"12.50"`), at most six decimal places.
 */
export const USD_AMOUNT: z.ZodType<number, number | string> = z
  .union([z.number(), z.string()])
  .transform((value, context) => {
    const micro = usdToMicro(value);
    if (micro === null) {
      context.addIssue({
        code: "custom",
        message: "a dollar amount, 0 or more, with at most 6 decimal places",
      });
      return z.NEVER;
    }
    return micro;
  });

/**
 * The budgets as the AI settings send them, replacing what was saved: each
 * in US dollars of estimated cost a month, or null for none.
 */
const BUDGETS_BODY = z.strictObject({
  site: USD_AMOUNT.nullable(),
  perPerson: USD_AMOUNT.nullable(),
  tasks: z
    .array(
      z.strictObject({
        owner: z.string().min(1).max(214),
        name: z.string().min(1).max(100),
        limitUsd: USD_AMOUNT,
      })
    )
    .max(500),
});

/**
 * Saves the budgets sent in `body`, replacing the last, by `actorUserId`.
 * Refuses a body that isn't budgets, or names one task twice.
 */
export async function saveBudgets(
  db: PluginContext["db"],
  body: unknown,
  actorUserId: string | null
): Promise<Budgets> {
  const parsed = BUDGETS_BODY.safeParse(body);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        'Send the budgets as { "site": dollars or null, "perPerson": dollars or null, "tasks": [{ "owner": "...", "name": "...", "limitUsd": dollars }] }, each in US dollars of estimated cost a month.',
      logContext: { reason: "ai-budgets-invalid" },
    });
  }
  const tasks = parsed.data.tasks.map(task => ({
    owner: task.owner,
    name: task.name,
    limitMicroUsd: task.limitUsd,
  }));
  const named = new Set(tasks.map(task => JSON.stringify([task.owner, task.name])));
  if (named.size !== tasks.length) {
    throw NextlyError.invalidInput({
      message: "Give each task one budget: a task is named twice.",
      logContext: { reason: "ai-budgets-task-twice" },
    });
  }
  const budgets: Budgets = {
    site: parsed.data.site,
    perPerson: parsed.data.perPerson,
    tasks,
  };
  await writeSetting(db, BUDGETS_KEY, budgets, actorUserId);
  return budgets;
}

/** A limit as a route answers it: micro-dollars, and the same in dollars. */
interface LimitView {
  readonly limitMicroUsd: number;
  readonly limitUsd: string;
}

/** The budgets as the AI settings' routes answer them. */
export interface BudgetsView {
  readonly site: LimitView | null;
  readonly perPerson: LimitView | null;
  readonly tasks: readonly (LimitView & { owner: string; name: string })[];
}

function limitView(micro: number): LimitView {
  return { limitMicroUsd: micro, limitUsd: microToUsd(micro) };
}

/** `budgets` as a route answers them. */
export function budgetsView(budgets: Budgets): BudgetsView {
  return {
    site: budgets.site === null ? null : limitView(budgets.site),
    perPerson: budgets.perPerson === null ? null : limitView(budgets.perPerson),
    tasks: budgets.tasks.map(task => ({
      owner: task.owner,
      name: task.name,
      ...limitView(task.limitMicroUsd),
    })),
  };
}
