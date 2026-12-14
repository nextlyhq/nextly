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
 * The result step: hands the answer where the task says. For the caller it
 * is the answer as the model gave it, which core checks against the task's
 * shape before handing it back. A suggestion or a draft would be written
 * here, as the person, and never published; since core's check comes after
 * this step, one is written only from an answer that fits the task's shape.
 */
export function handResult(
  _run: PipelineRun,
  handed: HandedAnswer,
  _deps: StepDeps
): Promise<unknown> {
  return Promise.resolve(handed.answer);
}
