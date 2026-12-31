import { cacheKeyOf, cacheKeyParts } from "../../cache/key";
import { cacheOf, type CacheSite } from "../../cache/started";
import {
  answerBytes,
  findKept,
  forgetIfUnchanged,
  KEPT_ANSWER_MAX_BYTES,
  keepAnswer,
} from "../../cache/store";
import type {
  HandedAnswer,
  ModelAnswer,
  PipelineRun,
  Prepared,
} from "../types";

import type { StepDeps } from "./deps";

/**
 * The entry each answer this step found came from, by the answer's own
 * object, with what the entry held when it was read: how
 * {@link forgetCachedAnswer} drops it when core's check refuses it, and only
 * while it still holds that. Held weakly, so an answer the run is done with
 * takes its entry along.
 */
const foundUnder = new WeakMap<
  HandedAnswer,
  { readonly site: CacheSite; readonly key: string; readonly stored: unknown }
>();

/** The name an error is logged by: its class alone, never its message, which may quote what was written. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * The cache step: an earlier answer for the same task (its owner and
 * name), version, role and model, instructions and data, kept for the same
 * person, so a repeat costs nothing. Given what the run would send: the
 * data with never-send fields already left out and the target read as the
 * run's caller, so a key is never made from a field that isn't sent, and an
 * answer is only found for a request this caller would make now.
 *
 * Nothing is looked up for a task that may not be cached, or for a run that
 * asks for a new result. A probe looks as a run does, and its find is no
 * use of the entry. A cached answer goes through core's own check of
 * the task's shape before it is used, as a fresh one does. A lookup that
 * fails is logged and read as nothing kept: the run asks the model.
 */
export async function lookInCache(
  run: PipelineRun,
  prepared: Prepared,
  deps: StepDeps
): Promise<HandedAnswer | undefined> {
  if (!run.task.cacheable || run.request.fresh === true) return undefined;
  const site = cacheOf(deps.runtime);
  if (site === undefined) return undefined;
  const key = cacheKeyOf(
    cacheKeyParts(run, prepared, deps.runtime.options.providers)
  );
  try {
    // A probe only asks whether an answer is kept: it uses none, so it
    // moves no entry's last use and writes nothing.
    const kept = await findKept(
      site.db,
      key,
      new Date(),
      run.request.probe === true ? "peek" : "use"
    );
    if (kept === undefined) return undefined;
    const handed: HandedAnswer = { answer: kept.answer };
    foundUnder.set(handed, { site, key, stored: kept.stored });
    return handed;
  } catch (error) {
    site.logger.warn("A kept AI answer could not be read", {
      kind: "ai-cache-read-failed",
      task: `${run.task.owner}/${run.task.name}`,
      error: errorName(error),
    });
    return undefined;
  }
}

/**
 * Drops the entry `cached` was found under, when core's check refused it,
 * so the next run asks the model: only while the entry still holds the
 * answer that was found, so one a fresh run kept under the key since stays.
 * Nothing for an answer this step didn't find. A failure is logged and the
 * run goes on as it would.
 */
export async function forgetCachedAnswer(cached: HandedAnswer): Promise<void> {
  const found = foundUnder.get(cached);
  if (found === undefined) return;
  foundUnder.delete(cached);
  try {
    await forgetIfUnchanged(found.site.db, found.key, found.stored);
  } catch (error) {
    found.site.logger.warn("A refused AI answer could not be dropped", {
      kind: "ai-cache-forget-failed",
      error: errorName(error),
    });
  }
}

/**
 * Keeps an answer for a later run of the same input, when the task may be
 * cached: the model's answer as it came, which core's own check of the
 * task's output shape (`request.checkAnswer`) passed. The answer, not the
 * value the check made of it, since a found answer is checked again, and a
 * value the shape's transforms already ran on may not pass a second time.
 *
 * Kept only when the role's own model answered: an answer its fallback gave
 * is not, so a found answer is always the model the key names. Not kept
 * when it takes more than {@link KEPT_ANSWER_MAX_BYTES} as JSON, or can't be
 * written as JSON at all. A keep that fails, the measuring included, is
 * logged and never fails the run, which has its answer.
 */
export async function keepInCache(
  run: PipelineRun,
  prepared: Prepared,
  _handed: HandedAnswer,
  answer: ModelAnswer,
  deps: StepDeps
): Promise<void> {
  if (!run.task.cacheable) return;
  const site = cacheOf(deps.runtime);
  if (site === undefined) return;
  const by = answer.answeredBy;
  if (by.provider !== run.role.provider || by.model !== run.role.model) return;
  const task = `${run.task.owner}/${run.task.name}`;
  let bytes: number;
  try {
    bytes = answerBytes(answer.answer);
  } catch (error) {
    site.logger.warn(
      "An AI answer could not be written as JSON to keep for reuse",
      {
        kind: "ai-cache-answer-unserializable",
        task,
        error: errorName(error),
      }
    );
    return;
  }
  if (bytes > KEPT_ANSWER_MAX_BYTES) {
    site.logger.info("An AI answer was too large to keep for reuse", {
      kind: "ai-cache-answer-too-large",
      task,
      bytes,
      limit: KEPT_ANSWER_MAX_BYTES,
    });
    return;
  }
  try {
    await keepAnswer(
      site.db,
      {
        key: cacheKeyOf(
          cacheKeyParts(run, prepared, deps.runtime.options.providers)
        ),
        owner: run.task.owner,
        name: run.task.name,
        answer: answer.answer,
      },
      new Date()
    );
  } catch (error) {
    site.logger.warn("An AI answer could not be kept for reuse", {
      kind: "ai-cache-keep-failed",
      task,
      error: errorName(error),
    });
  }
}
