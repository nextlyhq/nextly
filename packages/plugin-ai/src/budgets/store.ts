import { NextlyError } from "@nextlyhq/plugin-sdk";
// The database, or a transaction on it: the same reads and writes either way.
import type { PluginTransaction } from "@nextlyhq/plugin-sdk/schema";
import { z } from "zod";

import { microToUsd, usdToMicro } from "./money";
import { NO_BUDGETS, STORED_BUDGETS, TASK_NAMED, type Budgets } from "./rules";
import { readSetting, writeSetting } from "./settings-row";

/** The settings row the budgets are saved under. */
export const BUDGETS_KEY = "budgets";

/**
 * The budgets saved in the AI settings (none on a site that never saved
 * any), or null when what is saved no longer parses (edited by hand).
 */
async function storedBudgets(db: PluginTransaction): Promise<Budgets | null> {
  const saved = await readSetting(db, BUDGETS_KEY);
  if (saved === undefined) return NO_BUDGETS;
  const parsed = STORED_BUDGETS.safeParse(saved);
  return parsed.success ? parsed.data : null;
}

/**
 * The budgets a save replaces: those saved, or none where what is saved no
 * longer parses, so the owner can always save budgets over a row edited by
 * hand. Each limit the save then sends is set afresh.
 */
export async function budgetsToReplace(
  db: PluginTransaction
): Promise<Budgets> {
  return (await storedBudgets(db)) ?? NO_BUDGETS;
}

/**
 * The budgets saved in the AI settings; none on a site that never saved any.
 * Budgets that no longer parse (edited by hand) are refused rather than read
 * as none, since a run would then spend past limits the owner set.
 */
export async function readBudgets(db: PluginTransaction): Promise<Budgets> {
  const budgets = await storedBudgets(db);
  if (budgets === null) {
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "The AI budgets can't be read, so no AI task was run. Save the budgets again in the AI settings.",
      logContext: { reason: "ai-budgets-unreadable" },
    });
  }
  return budgets;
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
    .array(z.strictObject({ ...TASK_NAMED, limitUsd: USD_AMOUNT }))
    .max(500),
});

/**
 * A time for a limit set now, as ISO 8601: now, or a millisecond after
 * `previous` where the clock hasn't passed it, so a limit set again always
 * reads as set later than before.
 */
function setNow(previous: string | null): string {
  const after = previous === null ? Number.NaN : Date.parse(previous) + 1;
  const now = Date.now();
  return new Date(
    Number.isNaN(after) ? now : Math.max(now, after)
  ).toISOString();
}

/**
 * When a limit saved as `next` was set: none for no limit; the time it was
 * set before (`previousAt`) where the save leaves it as it was (`previous`);
 * now where the save adds or changes it.
 */
function setAtOf(
  next: number | null,
  previous: number | null | undefined,
  previousAt: string | null
): string | null {
  if (next === null) return null;
  return next === previous ? previousAt : setNow(previousAt);
}

/**
 * Saves the budgets sent in `body` over `before`, replacing them, by
 * `actorUserId`. Each limit keeps the time it was set unless this save adds
 * or changes it. Refuses a body that isn't budgets, or names one task twice.
 */
export async function saveBudgets(
  db: PluginTransaction,
  body: unknown,
  actorUserId: string | null,
  before: Budgets
): Promise<Budgets> {
  const parsed = BUDGETS_BODY.safeParse(body);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        'Send the budgets as { "site": dollars or null, "perPerson": dollars or null, "tasks": [{ "owner": "...", "name": "...", "limitUsd": dollars }] }, each in US dollars of estimated cost a month.',
      logContext: { reason: "ai-budgets-invalid" },
    });
  }
  const tasks = parsed.data.tasks.map(task => {
    const kept = before.tasks.find(
      each => each.owner === task.owner && each.name === task.name
    );
    return {
      owner: task.owner,
      name: task.name,
      limitMicroUsd: task.limitUsd,
      limitSetAt: setAtOf(
        task.limitUsd,
        kept?.limitMicroUsd,
        kept?.limitSetAt ?? null
      ),
    };
  });
  const named = new Set(
    tasks.map(task => JSON.stringify([task.owner, task.name]))
  );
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
    siteSetAt: setAtOf(parsed.data.site, before.site, before.siteSetAt),
    perPersonSetAt: setAtOf(
      parsed.data.perPerson,
      before.perPerson,
      before.perPersonSetAt
    ),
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
