/**
 * The data run vocabulary the table stores.
 *
 * Which state may follow which is the domain's question, answered in
 * `domains/data/runs/run-states.ts`; this module only names the values a
 * row can hold, so the three dialect schemas and the domain share one list.
 *
 * @module schemas/data-runs/types
 */

/**
 * The states a run can be in.
 *
 * - `queued`: recorded, waiting for a runner to take its next step.
 * - `running`: a runner is taking steps.
 * - `waiting_for_approval`: stopped until a person approves what it will do.
 * - `paused`: stopped on purpose, kept at its position; resuming queues it.
 * - `cancelled`: a person stopped it; what it had done is kept.
 * - `failed`: a step failed; what it had done is kept, and it may be resumed.
 * - `done`: finished, with its result.
 *
 * "No runner is set up" is not a state, and is not stored: it is worked out
 * when a run is read, from the site's scheduled-work rule. A queued run with
 * no runner keeps `queued`, so it starts by itself once a runner exists.
 */
export const DATA_RUN_STATES = [
  "queued",
  "running",
  "waiting_for_approval",
  "paused",
  "cancelled",
  "failed",
  "done",
] as const;

export type DataRunState = (typeof DATA_RUN_STATES)[number];

/**
 * Where a run's steps are taken: by the site's jobs runner, or in the CLI's
 * own process on the person's machine.
 */
const DATA_RUN_RUNNERS = ["jobs", "local"] as const;

export type DataRunRunner = (typeof DATA_RUN_RUNNERS)[number];
