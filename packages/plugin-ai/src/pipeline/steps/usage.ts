import type { RunRecord } from "../types";

import type { StepDeps } from "./deps";

/**
 * The usage step: the run's record, however it ended, for the ledger row
 * kept here. Core already emits the run's usage event once the pipeline
 * hands back, carrying what the run used and how many fields it left out
 * (`fieldsLeftOut`), so until the ledger is in place there is nothing more
 * to record. The pipeline's record says `answered` for a run whose answer
 * core then refuses: the event's result is the run's own.
 */
export function recordUsage(
  _record: RunRecord,
  _deps: StepDeps
): Promise<void> {
  return Promise.resolve();
}
