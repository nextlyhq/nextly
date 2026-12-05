/**
 * What a cancelled run does with the side effects it held back.
 *
 * A run's writes hold their side effects (webhooks, emails, search and page
 * updates) until the run ends. When a person cancels a run, what it already
 * wrote stays, so those held effects are released for that much: "end
 * early". The step runner calls this before it marks the run cancelled, and
 * calls it again if marking fails and a later pass retries, so it must be
 * safe to call more than once for one run.
 *
 * Until held side effects exist, nothing is held and there is nothing to
 * release: {@link NO_HELD_EFFECTS} is that.
 *
 * @module domains/data/runs/run-held-effects
 */

export interface RunHeldEffects {
  /** Release what the run held for the work it did. Idempotent per run. */
  endEarly(runId: string): Promise<void>;
}

/** Nothing is held, so nothing is released. */
export const NO_HELD_EFFECTS: RunHeldEffects = {
  endEarly: async () => {},
};
