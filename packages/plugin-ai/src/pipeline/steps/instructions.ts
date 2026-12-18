import type { PipelineRun } from "../types";

import type { StepDeps } from "./deps";

/**
 * The instructions step: the site's own instructions for a run (its brand
 * voice, the protected terms its content uses, and the instructions for the
 * collection and the fields the task reads), sent in the instruction part
 * after the task's own. The site has none yet, so the instruction part holds
 * the task's text alone.
 */
export function siteInstructions(
  _run: PipelineRun,
  _deps: StepDeps
): Promise<readonly string[]> {
  return Promise.resolve([]);
}
