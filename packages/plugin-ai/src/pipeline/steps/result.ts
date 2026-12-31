import type { AITaskResultTarget } from "@nextlyhq/plugin-sdk";

import {
  keepRunDraft,
  keepRunSuggestion,
  suggestionSiteOf,
} from "../../suggestions/keep";
import {
  imageInputUnavailable,
  resultFieldHeldBack,
  resultTargetUnavailable,
} from "../errors";
import { fieldToSend, rulesFor } from "../never-send";
import type {
  AnsweredBy,
  KeptResult,
  PipelineRun,
  PipelineTask,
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
 * anything is read or sent: it must not spend. A draft or a suggestion can't
 * be kept on a Nextly that hands the run no place for one, nor for a field the
 * site holds back from AI, or holds a part of back: the model isn't told of
 * that part, and a result written without it would take it away.
 */
export async function checkResultTarget(
  run: PipelineRun,
  { runtime, site }: StepDeps
): Promise<void> {
  const { task, request } = run;
  if (task.resultGoesTo === "caller") return;
  const named = `${task.owner}/${task.name}`;
  const place =
    task.resultGoesTo === "draft" ? request.draft : request.suggestion;
  if (place === undefined) {
    throw resultTargetUnavailable(named, TARGET_NAMES[task.resultGoesTo]);
  }
  suggestionSiteOf(runtime);
  const { collection = "", field = "" } = request.target ?? {};
  const rules = rulesFor(
    collection,
    await site.neverSend(),
    await site.collectionFacts(collection)
  );
  const { leftOut } = fieldToSend(field, place.entry[field] ?? null, rules);
  if (rules.holdsSubmissions || leftOut.length > 0) {
    throw resultFieldHeldBack(named, field);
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
 * reaches it. A result for the caller needs nothing here. A draft is saved by
 * core, as the person and never live, from `checked`, the answer as core
 * checked it, with the record of what made it; then one activity line names
 * the task and the entry. The draft stands whether or not the line is
 * written. A suggestion is kept here, beside the field it is for.
 */
export async function handResult(
  run: PipelineRun,
  checked: unknown,
  answeredBy: AnsweredBy,
  deps: StepDeps
): Promise<KeptResult | undefined> {
  const { task, request } = run;
  if (task.resultGoesTo === "suggestion") {
    return keepRunSuggestion(run, checked, answeredBy, deps.runtime);
  }
  if (task.resultGoesTo === "draft" && request.draft !== undefined) {
    const kept = await keepRunDraft(run, checked, answeredBy, deps.runtime);
    await deps.site.draftSaved(run, answeredBy).catch(() => undefined);
    return kept;
  }
  return undefined;
}
