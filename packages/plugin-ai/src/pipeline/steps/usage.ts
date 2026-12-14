import { AI_PLUGIN_NAME } from "../../name";
import type { RunRecord } from "../types";

import type { StepDeps } from "./deps";

/**
 * The usage step: the run's record, however it ended. Core emits the run's
 * usage event itself once the pipeline hands back; the ledger row is kept
 * here. Until the ledger is in place, a run that left fields out notes how
 * many in the site's log, by count and never by value, so what wasn't sent is
 * on record.
 */
export function recordUsage(record: RunRecord, deps: StepDeps): Promise<void> {
  if (record.leftOutFields > 0) {
    deps.site.logger.info(
      `${AI_PLUGIN_NAME}: the run of "${record.task.owner}/${record.task.name}" left ${record.leftOutFields} field(s) out of its request, as the site never sends them.`
    );
  }
  return Promise.resolve();
}
