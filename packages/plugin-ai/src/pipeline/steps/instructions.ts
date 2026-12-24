import {
  instructionParts,
  refuseOverlongParts,
  type RunScope,
} from "../../instructions/parts";
import { instructionsOf } from "../../instructions/started";
import type { PipelineRun, RunData } from "../types";

import type { StepDeps } from "./deps";

/**
 * What a run works on, from what it sends: its target's collection or
 * Single, and the fields of the entry the data step gathered, in the order
 * the task reads them. A field the data step left out (one the site never
 * sends) is not among them, so its instruction stays out too.
 */
function scopeOf(run: PipelineRun, data: RunData): RunScope {
  const sent = data.content.entry?.fields ?? {};
  return {
    collection: run.request.target?.collection ?? null,
    fields: run.task.reads.filter(field =>
      Object.prototype.hasOwnProperty.call(sent, field)
    ),
  };
}

/**
 * The instructions step: the site's own instructions for a run (its brand
 * voice, the protected terms the content sent uses, and the instructions
 * for the run's collection and for the fields it sends), sent in the
 * instruction part after the task's own. It runs once the data step has
 * gathered what will be sent, and reads the owner's rows in one read. A
 * run whose instructions come to more than one run carries is refused. A
 * runtime whose plugin never started has none, and sends the task's text
 * alone.
 */
export async function siteInstructions(
  run: PipelineRun,
  data: RunData,
  deps: StepDeps
): Promise<readonly string[]> {
  const reader = instructionsOf(deps.runtime);
  if (reader === undefined) return [];
  const scope = scopeOf(run, data);
  const parts = instructionParts(await reader.read(scope), scope, data.content);
  refuseOverlongParts(parts, `${run.task.owner}/${run.task.name}`, scope);
  return parts;
}
