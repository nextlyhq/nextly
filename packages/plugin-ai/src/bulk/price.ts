import {
  describeAITask,
  NextlyError,
  type AITaskDescribed,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import { runEstimateMicroUsd } from "../budgets/check";
import { readPriceOverrides } from "../budgets/price-store";
import { dayOf } from "../ledger/month";
import type { ResolvedRole } from "../roles/resolve";
import type { AIRuntime } from "../runtime";

import type { JobPosition, JobTask } from "./job";

type Db = PluginContext["db"];

/** One entry's estimated cost, or the refusal that names the model with no price. */
export async function entryCostOf(
  db: Db,
  runtime: AIRuntime,
  { owner, name, declaration }: AITaskDescribed,
  role: ResolvedRole,
  now: Date
): Promise<number | NextlyError> {
  const task = { ...declaration, owner, name };
  const overrides = await readPriceOverrides(db);
  try {
    return runEstimateMicroUsd(
      { task, role },
      runtime.options.providers,
      overrides,
      dayOf(now)
    );
  } catch (error) {
    if (NextlyError.is(error) && String(error.code) === "AI_MODEL_NOT_PRICED") {
      return error;
    }
    throw error;
  }
}

/** One entry's estimated cost in micro-dollars, or null where a model has no price. */
export type EntryCost = number | null;

/** A cost as a job keeps it. */
export const costKept = (cost: number | NextlyError): EntryCost =>
  typeof cost === "number" ? cost : null;

/**
 * What one entry of a job of `task` is estimated at now, by the model its role
 * is mapped to now. Undefined where that can't be told (the task is gone, or
 * no model serves it): the entry's own run then says so.
 */
export async function entryCostNow(
  db: Db,
  runtime: AIRuntime,
  task: JobTask,
  now: Date
): Promise<EntryCost | undefined> {
  const described = describeAITask(task);
  if (described === undefined) return undefined;
  try {
    const role = await runtime.role(described.role);
    return costKept(await entryCostOf(db, runtime, described, role, now));
  } catch (error) {
    if (NextlyError.is(error)) return undefined;
    throw error;
  }
}

/**
 * Whether an entry costs more now than was agreed to. A price nobody knows any
 * more may be more. Where none was known, whoever agreed was shown no cost, so
 * any is more, but for a model that is priced at nothing.
 */
function isDearer(agreed: EntryCost, now: EntryCost): boolean {
  return agreed === null
    ? now !== null && now > 0
    : now === null || now > agreed;
}

/**
 * The job's price before its next entry, at `now` an entry: gone on with where
 * that is no more than was agreed to, else asked about (`asked`), for the job
 * to pause. A job resumed after it asked was resumed at what it asked, so that
 * is agreed to from then on, and a price that rose again meanwhile is asked
 * about again.
 */
export function priceBefore(
  { agreed, asked }: JobPosition["price"],
  now: EntryCost | undefined
): JobPosition["price"] {
  const accepted = asked === null ? agreed : asked.entryCost;
  return now !== undefined && isDearer(accepted, now)
    ? { agreed: accepted, asked: { entryCost: now } }
    : { agreed: accepted, asked: null };
}
