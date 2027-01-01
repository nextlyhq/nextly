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
import {
  aiSetupAnswerNeeded,
  aiSetupEnvFileUnsafe,
  aiSetupEnvValueDiffers,
  aiSetupFlagInvalid,
  aiSetupKeyAsArgument,
  aiSetupKeyShape,
  aiSetupProviderNeedsConfig,
  aiSetupSiteHasNoAI,
  aiSetupTurnedOff,
} from "../../errors/areas/ai";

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

/** A key test's failed check under `code`, as the command reads it. */
function checkFailed(code: string, publicMessage: string): NextlyError {
  return new NextlyError({ code, publicMessage });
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
      `The AI task "${TASK}" keeps its result as a suggestion, and this version of Nextly gives it no place to. Upgrade Nextly and @nextlyhq/plugin-ai together. Nothing was sent to a model, and nothing was written.`
    ),
  AI_IMAGE_INPUT_UNAVAILABLE: () =>
    runError(
      "AI_IMAGE_INPUT_UNAVAILABLE",
      `The AI task "${TASK}" needs a model to see an image, which this version of @nextlyhq/plugin-ai can't send yet. Nothing was sent to a model, and nothing was written.`
    ),
  AI_BUDGET_USED_UP: () =>
    runError(
      "AI_BUDGET_USED_UP",
      `The AI task "${TASK}" wasn't run: it would take the site's monthly AI budget past its limit. The budget starts again on 1 January 2027 (UTC). Nothing was sent to a model.`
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
  // A key test's failed checks, each as `nextly ai test` reads one: the
  // check's code and its message, as `@nextlyhq/plugin-ai`'s key test words
  // it (`packages/plugin-ai/src/test-my-key/failure.ts`).
  AI_KEY_REFUSED: () =>
    checkFailed("AI_KEY_REFUSED", "The key was refused. Check OPENAI_API_KEY."),
  AI_KEY_MISSING: () =>
    checkFailed(
      "AI_KEY_MISSING",
      'No key is set for "openai". Set OPENAI_API_KEY where the site runs, or save one in Settings › AI.'
    ),
  AI_KEY_UNREADABLE: () =>
    checkFailed(
      "AI_KEY_UNREADABLE",
      'The stored key for "openai" can\'t be read since the site secret changed. Enter it again in Settings › AI.'
    ),
  AI_MODEL_UNKNOWN: () =>
    checkFailed(
      "AI_MODEL_UNKNOWN",
      '"openai" doesn\'t know the model "gpt-6.2-sool" the "writer" role names. Check the model\'s name in Settings › AI or in ai({ roles }).'
    ),
  AI_MODEL_NO_ACCESS: () =>
    checkFailed(
      "AI_MODEL_NO_ACCESS",
      'The key for "openai" may not use the model "gpt-6.2-sol". Give it access in the provider\'s account, or choose another model for the "writer" role.'
    ),
  AI_RATE_LIMITED: () =>
    checkFailed(
      "AI_RATE_LIMITED",
      '"openai" is limiting requests from this key. Wait a minute and test again, or check the account\'s limits.'
    ),
  AI_PROVIDER_QUOTA_USED_UP: () =>
    checkFailed(
      "AI_PROVIDER_QUOTA_USED_UP",
      "The provider says the account has no credit left. Check its billing."
    ),
  AI_STRUCTURED_OUTPUT_UNSUPPORTED: () =>
    checkFailed(
      "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
      'The model "llama3.2" didn\'t answer in the shape asked. The "fast" role needs structured output: choose a model that supports it.'
    ),
  AI_VISION_UNSUPPORTED: () =>
    checkFailed(
      "AI_VISION_UNSUPPORTED",
      'The model "llama3.2" didn\'t name the colour of the tiny image it was sent, so it may not see images. The "vision" role needs a model that takes images in: choose one in Settings › AI or in ai({ roles }).'
    ),
  // As core's key test refuses a site with no AI and an AI package too old
  // to test keys (`domains/ai/ai-key-test.ts`).
  AI_NOT_CONFIGURED: () =>
    NextlyError.serviceUnavailable({
      publicMessage:
        "AI isn't set up on this site, so there are no keys to test.",
      logContext: { reason: "ai-no-ai-package" },
    }),
  AI_KEY_TEST_UNAVAILABLE: () =>
    NextlyError.serviceUnavailable({
      publicMessage:
        "This version of the AI package can't test keys. Upgrade it and Nextly together.",
      logContext: { reason: "ai-key-test-unavailable" },
    }),
  // `nextly ai setup`'s refusals, as `cli/commands/ai-setup.ts` throws them.
  AI_SETUP_KEY_AS_ARGUMENT: () => aiSetupKeyAsArgument("--key"),
  AI_SETUP_ANSWER_NEEDED: () =>
    aiSetupAnswerNeeded(
      "which AI provider to use",
      "--provider <openai|anthropic|google|mistral|gateway>"
    ),
  AI_SETUP_KEY_SHAPE: () => aiSetupKeyShape("OPENAI_API_KEY"),
  AI_SETUP_ENV_FILE_UNSAFE: () =>
    aiSetupEnvFileUnsafe(".env", "git doesn't ignore it"),
  AI_SETUP_ENV_VALUE_DIFFERS: () =>
    aiSetupEnvValueDiffers(".env.local", "OPENAI_API_KEY"),
  AI_SETUP_PROVIDER_NEEDS_CONFIG: () =>
    aiSetupProviderNeedsConfig(
      "azure needs its address or account in the config, which setup doesn't write.",
      [
        'import { ai } from "@nextlyhq/plugin-ai";',
        "// in defineConfig({ plugins: [...] }):",
        'ai({ providers: [{ kind: "azure", resourceName: "<your-resource>" }] }),',
      ]
    ),
  AI_SETUP_FLAG_INVALID: () =>
    aiSetupFlagInvalid(
      "--budget",
      "a dollar amount, such as 20 or 12.50: the monthly site budget in US dollars of estimated cost"
    ),
  AI_SETUP_TURNED_OFF: () => aiSetupTurnedOff(),
  AI_SETUP_SITE_HAS_NO_AI: () =>
    aiSetupSiteHasNoAI("staging.example.com", "nextly ai setup"),
} satisfies ErrorCases;
