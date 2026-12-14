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
 * The result step: hands the answer where the task says. The answer it sees
 * has passed core's own check of the task's output shape
 * (`request.checkAnswer`); an answer the check refuses never reaches it. The
 * one exception is a run with no check to call (a task core holds no
 * declaration for), whose answer goes back to the caller only, for core to
 * check at the end, and is never written. A suggestion or a draft would be
 * written here, as the person, and never published. Nothing is written yet.
 */
export function handResult(
  _run: PipelineRun,
  handed: HandedAnswer,
  _deps: StepDeps
): Promise<unknown> {
  return Promise.resolve(handed.answer);
}
