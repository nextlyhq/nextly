/**
 * What a cancelled run does with the side effects it held back.
 *
 * A run's writes hold their side effects (webhooks, emails, search and page
 * updates) until the run ends. When a person cancels a run, what it already
 * wrote stays, so those held effects are released for that much: "end
 * early".
 *
 * It is called in the transaction that marks the run cancelled, and only
 * once that mark has landed, so the release is handed over exactly when the
 * run ends and never while a step may still be writing. Work outside the
 * database belongs in a job queued on that transaction: should it roll back,
 * the job goes with it, and the cancel tried again calls this again.
 *
 * Until held side effects exist, nothing is held and there is nothing to
 * release: {@link NO_HELD_EFFECTS} is that.
 *
 * @module domains/data/runs/run-held-effects
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

export interface RunHeldEffects {
  /** Release what the run held for the work it did, in the cancel's `tx`. */
  endEarly(runId: string, tx: TransactionContext): Promise<void>;
}

/** Nothing is held, so nothing is released. */
export const NO_HELD_EFFECTS: RunHeldEffects = {
  endEarly: async () => {},
};
