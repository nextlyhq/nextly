import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";
import { z } from "zod";

import { readSetting, writeSetting } from "../budgets/settings-row";
import type { AIModelTarget } from "../options";

/** The AI settings row the models Test my key passed are kept under. */
const TESTED_KEY = "tested-models";

/** The most passes kept: the newest win, so the row can't grow without end. */
const TESTED_MAX = 200;

/** One pass as stored: the provider, the model, and the role it passed for. */
const PASS = z.tuple([
  z.string().min(1).max(40),
  z.string().min(1).max(200),
  z.enum(AI_MODEL_ROLES),
]);

/**
 * The row's value, read as stored. An entry that isn't a pass with its role
 * (one kept before passes named their role, as a provider and a model alone)
 * is left out: which role it passed for can't be told, so it marks none.
 */
const TESTED = z
  .array(z.unknown())
  .max(TESTED_MAX)
  .catch([])
  .transform(entries =>
    entries.flatMap(entry => {
      const pass = PASS.safeParse(entry);
      return pass.success ? [pass.data] : [];
    })
  );

/** A model Test my key passed for one role. */
export interface TestedPass extends AIModelTarget {
  readonly role: AIModelRole;
}

/** The passes Test my key recorded, each a provider, a model and a role. */
export type TestedModels = ReadonlySet<string>;

/**
 * How one pass is named in {@link TestedModels}: a model passed for one role
 * is tested for that role alone, never for another it may also serve.
 */
export function testedName(target: AIModelTarget, role: AIModelRole): string {
  return JSON.stringify([target.provider, target.model, role]);
}

/** The passes a stored row holds; none for a row that isn't a list. */
export function testedFrom(value: unknown): TestedModels {
  return new Set(
    TESTED.parse(value).map(([provider, model, role]) =>
      testedName({ provider, model }, role)
    )
  );
}

/** The passes Test my key recorded on this site; none when the row can't be read. */
export async function readTestedModels(
  db: PluginContext["db"]
): Promise<TestedModels> {
  return testedFrom(await readSetting(db, TESTED_KEY));
}

/**
 * Notes that each of `passed` answered Test my key for its role, so the AI
 * settings no longer show it as untested for that role. Kept with those
 * noted before, the newest last; a pass noted again moves to the end. An
 * entry kept from before passes named their role is dropped, as it marks
 * nothing. Two tests saving at once can each keep only their own: the next
 * test notes the other's again.
 */
export async function noteTestedModels(
  db: PluginContext["db"],
  passed: readonly TestedPass[],
  by: string | null
): Promise<void> {
  if (passed.length === 0) return;
  const kept = TESTED.parse(await readSetting(db, TESTED_KEY));
  const names = new Set(passed.map(pass => testedName(pass, pass.role)));
  const next = [
    ...kept.filter(
      ([provider, model, role]) =>
        !names.has(testedName({ provider, model }, role))
    ),
    ...passed.map(pass => [pass.provider, pass.model, pass.role] as const),
  ].slice(-TESTED_MAX);
  await writeSetting(db, TESTED_KEY, next, by);
}
