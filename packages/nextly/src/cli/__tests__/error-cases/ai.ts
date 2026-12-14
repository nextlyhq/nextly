/**
 * The AI run codes' cases: each error as `@nextlyhq/plugin-ai`'s run pipeline
 * throws it (`packages/plugin-ai/src/pipeline/errors.ts`), for a run of the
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
  AI_RESULT_TARGET_UNAVAILABLE: () =>
    runError(
      "AI_RESULT_TARGET_UNAVAILABLE",
      `The AI task "${TASK}" saves its result as a suggestion, which this version of @nextlyhq/plugin-ai can't do yet. Nothing was sent to a model, and nothing was written.`
    ),
  AI_PROVIDER_REFUSED: () =>
    runError(
      "AI_PROVIDER_REFUSED",
      `The AI provider "openai" refused its key for the "writer" role: it may have been revoked or mistyped. Nothing was written.`
    ),
  AI_PROVIDER_TIMED_OUT: () =>
    runError(
      "AI_PROVIDER_TIMED_OUT",
      `The AI provider "openai" didn't answer the "writer" role's request within 60 seconds, after 3 tries. Nothing was written.`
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
  AI_ANSWER_UNUSABLE: () =>
    runError(
      "AI_ANSWER_UNUSABLE",
      `The model's answer for the AI task "${TASK}" couldn't be used: it isn't in the shape the task asks for. Nothing was written.`
    ),
} satisfies ErrorCases;
