import type { AITaskResultTarget } from "@nextlyhq/plugin-sdk";

import {
  draftFieldHeldBack,
  imageInputUnavailable,
  resultTargetUnavailable,
} from "../errors";
import { fieldToSend, rulesFor } from "../never-send";
import type { PipelineSite } from "../site";
import type { HandedAnswer, PipelineRun, PipelineTask } from "../types";

import type { StepDeps } from "./deps";

/** How a result target is named in a message. */
const TARGET_NAMES: Record<AITaskResultTarget, string> = {
  caller: "result for the caller",
  suggestion: "suggestion",
  draft: "draft",
};

/**
 * Refuses a run whose result can't be kept where its task says, before
 * anything is read or sent: it must not spend. A suggestion can't be kept by
 * this version, nor a draft on a Nextly that hands the run no place for one,
 * nor a draft in a field the site holds back from AI, or holds a part of back:
 * the model isn't told of that part, and a result written without it would
 * take it away.
 */
export async function checkResultTarget(
  run: PipelineRun,
  site: PipelineSite
): Promise<void> {
  const { task, request } = run;
  if (task.resultGoesTo === "caller") return;
  const named = `${task.owner}/${task.name}`;
  if (task.resultGoesTo !== "draft" || request.draft === undefined) {
    throw resultTargetUnavailable(named, TARGET_NAMES[task.resultGoesTo]);
  }
  const { collection = "", field = "" } = request.target ?? {};
  const rules = rulesFor(
    collection,
    await site.neverSend(),
    await site.collectionFacts(collection)
  );
  const { leftOut } = fieldToSend(
    field,
    request.draft.entry[field] ?? null,
    rules
  );
  if (rules.holdsSubmissions || leftOut.length > 0) {
    throw draftFieldHeldBack(named, field);
  }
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
 * reaches it. A draft is saved by core, as the person and never live, from
 * `checked`, the answer as core checked it; then one activity line names the
 * task and the entry. The draft stands whether or not the line is written.
 */
export async function handResult(
  run: PipelineRun,
  handed: HandedAnswer,
  checked: unknown,
  deps: StepDeps
): Promise<unknown> {
  const { task, request } = run;
  if (task.resultGoesTo === "draft" && request.draft !== undefined) {
    await request.draft.save(checked);
    await deps.site.draftSaved(run).catch(() => undefined);
  }
  return handed.answer;
}
