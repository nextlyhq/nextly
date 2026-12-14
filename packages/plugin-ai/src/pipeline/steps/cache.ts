import type {
  CheckedAnswer,
  ModelAnswer,
  PipelineRun,
  Prepared,
} from "../types";

import type { StepDeps } from "./deps";

/**
 * The cache step: an earlier checked answer for the same task (its owner and
 * name), input, version, model and instructions, so a repeat costs nothing.
 * Given what the run would send, the data with never-send fields already left
 * out, so a key is never made from a field that isn't sent. No answers are
 * kept yet, so every run is a miss.
 */
export function lookInCache(
  _run: PipelineRun,
  _prepared: Prepared,
  _deps: StepDeps
): Promise<CheckedAnswer | undefined> {
  return Promise.resolve(undefined);
}

/**
 * Keeps a checked answer for a later run of the same input, when the task
 * may be cached. Called only for an answer that passed the task's shape, with
 * the model that gave it. Nothing is kept yet.
 */
export function keepInCache(
  _run: PipelineRun,
  _prepared: Prepared,
  _checked: CheckedAnswer,
  _answer: ModelAnswer,
  _deps: StepDeps
): Promise<void> {
  return Promise.resolve();
}
