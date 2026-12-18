import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { readSetting, writeSetting } from "../budgets/settings-row";
import type { AIModelTarget } from "../options";

/** The AI settings row the models Test my key passed are kept under. */
const TESTED_KEY = "tested-models";

/** The most models kept: the newest win, so the row can't grow without end. */
const TESTED_MAX = 200;

/** The row's value, read as stored: a list of a provider and a model. */
const TESTED = z
  .array(z.tuple([z.string().min(1).max(40), z.string().min(1).max(200)]))
  .max(TESTED_MAX)
  .catch([]);

/** The models Test my key passed, each as a provider and a model. */
export type TestedModels = ReadonlySet<string>;

/** How one model is named in {@link TestedModels}. */
export function testedName(target: AIModelTarget): string {
  return JSON.stringify([target.provider, target.model]);
}

/** The models Test my key passed on this site; none when the row can't be read. */
export async function readTestedModels(
  db: PluginContext["db"]
): Promise<TestedModels> {
  const kept = TESTED.parse(await readSetting(db, TESTED_KEY));
  return new Set(
    kept.map(([provider, model]) => testedName({ provider, model }))
  );
}

/**
 * Notes that `passed` answered Test my key, so the AI settings no longer show
 * them as untested. Kept with those noted before, the newest last; a model
 * noted again moves to the end. Two tests saving at once can each keep only
 * their own: the next test notes the other's again.
 */
export async function noteTestedModels(
  db: PluginContext["db"],
  passed: readonly AIModelTarget[],
  by: string | null
): Promise<void> {
  if (passed.length === 0) return;
  const kept = TESTED.parse(await readSetting(db, TESTED_KEY));
  const names = new Set(passed.map(testedName));
  const next = [
    ...kept.filter(
      ([provider, model]) => !names.has(testedName({ provider, model }))
    ),
    ...passed.map(target => [target.provider, target.model] as const),
  ].slice(-TESTED_MAX);
  await writeSetting(db, TESTED_KEY, next, by);
}
