import type {
  HandedAnswer,
  ModelAnswer,
  PipelineRun,
  Prepared,
} from "../types";

import type { StepDeps } from "./deps";

/**
 * The cache step: an earlier answer for the same task (its owner and
 * name), input, version, model and instructions, so a repeat costs nothing.
 * Given what the run would send, the data with never-send fields already left
 * out, so a key is never made from a field that isn't sent. No answers are
 * kept yet, so every run is a miss. A cached answer goes back through core's
 * check of the task's shape like any other.
 */
export function lookInCache(
  _run: PipelineRun,
  _prepared: Prepared,
  _deps: StepDeps
): Promise<HandedAnswer | undefined> {
  return Promise.resolve(undefined);
}

/**
 * Keeps an answer for a later run of the same input, when the task may be
 * cached, with the model that gave it. This step runs BEFORE core checks the
 * answer against the task's output shape (core checks it only once the
 * pipeline hands it back), so the answer here is unchecked: a cache that
 * keeps answers must first check this one against the task's declared output
 * (`run.task.output`) itself, and keep nothing that fails, or an answer core
 * refuses would be served again from here. Nothing is kept yet.
 */
export function keepInCache(
  _run: PipelineRun,
  _prepared: Prepared,
  _handed: HandedAnswer,
  _answer: ModelAnswer,
  _deps: StepDeps
): Promise<void> {
  return Promise.resolve();
}
