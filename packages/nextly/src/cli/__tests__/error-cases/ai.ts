/**
 * The AI run codes' cases: each error as `@nextlyhq/plugin-ai`'s run pipeline
 * throws it (`packages/plugin-ai/src/pipeline/errors.ts`), or core's AI
 * service for an answer of the wrong shape, for a run of the
 * task `@acme/seo/meta-description` whose "writer" role is mapped to the
 * provider `openai`. Built here rather than imported, since core depends on
 * no AI package.
 *
 * @module cli/__tests__/error-cases/ai
 */
import { NextlyError } from "../../../errors/nextly-error";

import type { ErrorCases } from "./types";

const TASK = "@acme/seo/meta-description";

/** The pipeline's error under `code`, as the pipeline builds it. */
function runError(code: string, publicMessage: string): NextlyError {
  return new NextlyError({
    code,
    publicMessage,
    logContext: { provider: "openai", role: "writer" },
  });
}

export const AI_CASES = {
  AI_TARGET_NOT_FOUND: () =>
    runError(
      "AI_TARGET_NOT_FOUND",
      `The AI task "${TASK}" can't run: what this run names in "pages" isn't there, or isn't one its caller may read. Nothing was read or sent to a model.`
    ),
  AI_CALLER_NOT_RECHECKABLE: () =>
    runError(
      "AI_CALLER_NOT_RECHECKABLE",
      `The AI task "${TASK}" can't run: this version of Nextly can't confirm, during a run, that whoever it runs for may still use it. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was read or sent to a model.`
    ),
  AI_CALLER_NO_LONGER_STANDS: () =>
    runError(
      "AI_CALLER_NO_LONGER_STANDS",
      `The AI task "${TASK}" stopped: whoever it runs for may no longer use it (their API key revoked, expired or changed, or their account no longer active). Nothing more was sent to a model.`
    ),
  AI_RUN_HAS_NO_READER: () =>
    runError(
      "AI_RUN_HAS_NO_READER",
      `The AI task "${TASK}" reads content, and this run names no one to read it as: it was started as trusted server code. Run it as a person or with an API key. Nothing was read or sent to a model.`
    ),
  AI_TARGET_NOT_AN_ENTRY: () =>
    runError(
      "AI_TARGET_NOT_AN_ENTRY",
      `The AI task "${TASK}" reads the fields of one entry, and this run names "pages" without one, so there was nothing to read. Run it on one entry, or on a Single. Nothing was sent to a model.`
    ),
  AI_TASK_NOT_DESCRIBED: () =>
    runError(
      "AI_TASK_NOT_DESCRIBED",
      `The AI task "${TASK}" can't run: this version of Nextly doesn't describe its AI tasks to @nextlyhq/plugin-ai. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was sent to a model.`
    ),
  AI_RESULT_TARGET_UNAVAILABLE: () =>
    runError(
      "AI_RESULT_TARGET_UNAVAILABLE",
      `The AI task "${TASK}" saves its result as a suggestion, which this version of @nextlyhq/plugin-ai can't do yet. Nothing was sent to a model, and nothing was written.`
    ),
  AI_IMAGE_INPUT_UNAVAILABLE: () =>
    runError(
      "AI_IMAGE_INPUT_UNAVAILABLE",
      `The AI task "${TASK}" needs a model to see an image, which this version of @nextlyhq/plugin-ai can't send yet. Nothing was sent to a model, and nothing was written.`
    ),
  AI_BUDGET_USED_UP: () =>
    runError(
      "AI_BUDGET_USED_UP",
      `The AI task "${TASK}" wasn't run: it would take the site's monthly AI budget past its limit. $49.99 of $50.00 is used this month (estimated), and the budget starts again on 1 January 2027 (UTC). Nothing was read or sent to a model.`
    ),
  AI_MODEL_NOT_PRICED: () =>
    runError(
      "AI_MODEL_NOT_PRICED",
      `The AI task "${TASK}" wasn't run: a monthly AI budget applies to it, and the model "llama3.2" on the AI provider "ollama" has no price, so its cost can't be estimated. Give the model a price in the AI settings (a local model can be given a price of zero). Nothing was read or sent to a model.`
    ),
  AI_PROVIDER_REFUSED: () =>
    runError(
      "AI_PROVIDER_REFUSED",
      `The AI provider "openai" refused its key for the "writer" role: it may have been revoked or mistyped. Nothing was written.`
    ),
  AI_PROVIDER_TIMED_OUT: () =>
    runError(
      "AI_PROVIDER_TIMED_OUT",
      `The AI provider "openai" didn't answer the "writer" role's request in time, after 3 tries. Nothing was written.`
    ),
  AI_PROVIDER_UNREACHABLE: () =>
    runError(
      "AI_PROVIDER_UNREACHABLE",
      `The AI provider "openai" couldn't be reached for the "writer" role, after 3 tries. Nothing was written.`
    ),
  AI_PROVIDER_FAILED: () =>
    runError(
      "AI_PROVIDER_FAILED",
      `The AI provider "openai" failed to answer the "writer" role's request (status 503), after 3 tries. Nothing was written.`
    ),
  // As core's AI service refuses an answer the task's output shape doesn't
  // match (`unreadableAnswer` in `domains/ai/ai-service.ts`).
  AI_ANSWER_UNUSABLE: () =>
    NextlyError.externalService({
      publicMessage:
        "The AI provider's answer could not be read, so the run was stopped.",
      logContext: {
        reason: "ai-provider-answer-unreadable",
        issues: [{ path: ["alt"], message: "expected string" }],
      },
    }),
} satisfies ErrorCases;
