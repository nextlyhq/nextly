import type { AITaskResultTarget } from "@nextlyhq/plugin-sdk";

import { resultTargetUnavailable } from "../errors";
import type { HandedAnswer, PipelineRun, PipelineTask } from "../types";

import type { StepDeps } from "./deps";

/** How a result target is named in a message. */
const TARGET_NAMES: Record<AITaskResultTarget, string> = {
  caller: "result for the caller",
  suggestion: "suggestion",
  draft: "draft",
};

/**
 * Refuses a task whose result goes where this version can't write it, before
 * anything is read or sent: a run whose result can't be kept must not spend.
 * Only "back to the caller" can be handed on yet; suggestions and drafts
 * arrive with their store.
 */
export function checkResultTarget(task: PipelineTask): void {
  if (task.resultGoesTo !== "caller") {
    throw resultTargetUnavailable(
      `${task.owner}/${task.name}`,
      TARGET_NAMES[task.resultGoesTo]
    );
  }
}

/**
 * The result step: hands the answer where the task says. This step runs
 * BEFORE core checks the answer against the task's output shape (core checks
 * it only once the pipeline hands it back), so the answer here is unchecked.
 * For the caller that is safe: it is handed back as the model gave it, and
 * core refuses it there if it doesn't fit. A step that writes a suggestion or
 * a draft must first check the answer against the task's declared output
 * (`run.task.output`) itself, and write nothing that fails; it writes as the
 * person, and never publishes. Nothing is written yet.
 */
export function handResult(
  _run: PipelineRun,
  handed: HandedAnswer,
  _deps: StepDeps
): Promise<unknown> {
  return Promise.resolve(handed.answer);
}
