import type { AITaskResultTarget } from "@nextlyhq/plugin-sdk";

import {
  checkResultPlace,
  keepRunSuggestion,
  writeRunDraft,
} from "../../suggestions/write";
import { imageInputUnavailable, resultTargetUnavailable } from "../errors";
import {
  NOTHING_KEPT,
  type AnsweredBy,
  type HandedAnswer,
  type PipelineRun,
  type PipelineTask,
  type ResultKept,
} from "../types";

import type { StepDeps } from "./deps";

/** How a result target is named in a message. */
const TARGET_NAMES: Record<AITaskResultTarget, string> = {
  caller: "result for the caller",
  suggestion: "suggestion",
  draft: "draft",
};

/**
 * Refuses a run whose result can't be kept where its task says, before
 * anything is read or sent: a run whose result can't be kept must not spend.
 * A result for the caller is handed back as it is. A suggestion or a draft
 * needs one entry's one field, a caller to read as, a started plugin to keep
 * it and, for a draft, a target that holds drafts
 * ({@link checkResultPlace}). A target none of these (one core never lets a
 * task declare) is refused as unavailable.
 */
export async function checkResultTarget(
  run: PipelineRun,
  deps: StepDeps
): Promise<void> {
  const { task } = run;
  if (task.resultGoesTo === "caller") return;
  if (task.resultGoesTo === "suggestion" || task.resultGoesTo === "draft") {
    await checkResultPlace(run, deps);
    return;
  }
  throw resultTargetUnavailable(
    `${task.owner}/${task.name}`,
    TARGET_NAMES[task.resultGoesTo] ?? "result"
  );
}

/**
 * Refuses a task that needs a model to see an image, before anything is read
 * or sent. Every request this version builds is text, so such a run would be
 * paid for an answer, in the right shape, about an image the model never saw.
 */
export function checkAbilities(task: PipelineTask): void {
  if (task.abilities.imageInput) {
    throw imageInputUnavailable(`${task.owner}/${task.name}`);
  }
}

/**
 * The result step: hands the answer where the task says. The answer it sees
 * has passed core's own check of the task's output shape
 * (`request.checkAnswer`), fresh or from the cache, as the value core made
 * of it; an answer the check refuses, or one with no check to call, never
 * reaches it.
 *
 * A suggestion task's answer is kept as a suggestion beside the target's
 * field, for a person to accept or dismiss; a draft task's is saved into the
 * field as a draft, as the run's caller, through core's draft writer. Either
 * records what made it (`answeredBy`, the task, the person, the agent), and
 * neither is ever published. The answer is the value proposed for the
 * field, whole. Whatever the target, the answer goes back to core as well;
 * the step answers the suggestion it kept, if any.
 */
export async function handResult(
  run: PipelineRun,
  handed: HandedAnswer,
  answeredBy: AnsweredBy,
  deps: StepDeps
): Promise<ResultKept> {
  if (run.task.resultGoesTo === "suggestion") {
    return {
      suggestionId: await keepRunSuggestion(run, handed, answeredBy, deps),
    };
  }
  if (run.task.resultGoesTo === "draft") {
    await writeRunDraft(run, handed, answeredBy, deps);
  }
  return NOTHING_KEPT;
}
