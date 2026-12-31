import { NextlyError } from "@nextlyhq/plugin-sdk";
import {
  APICallError,
  embedMany,
  generateText,
  RetryError,
  streamText,
} from "ai";
import {
  AI_MODEL_ROLES,
  type AIProvider,
  type AIProviderEmbedOutcome,
  type AIProviderEmbedRequest,
  type AIProviderRunRequest,
  type AIProviderStatus,
  type AIRunUsage,
} from "nextly/ai-contract";

import { settingsSiteOf } from "./operations/settings/started";
import { settingsSummary } from "./operations/settings/summary";
import { AI_PERMISSION_REFS } from "./permissions";
import { SDK_TELEMETRY_OFF } from "./providers/sdk-telemetry";
import type { ResolvedRole } from "./roles/resolve";
import type { AIRunner, AIRuntime, RoleTarget } from "./runtime";
import { testKeys } from "./test-my-key/started";

/** Retries a provider call gets after its first attempt fails. */
const MAX_RETRIES = 2;

/**
 * A run's usage as core records it: whole token counts, and no cost, since
 * pricing a run is the ledger's to do from its dated price list.
 */
function usageOf(
  model: string,
  usage: { inputTokens?: number | undefined; outputTokens?: number | undefined }
): AIRunUsage {
  return {
    model,
    tokensIn: usage.inputTokens ?? 0,
    tokensOut: usage.outputTokens ?? 0,
    estimatedCostMicroUsd: null,
  };
}

/**
 * The model's answer as a value: JSON when it answered with JSON, otherwise
 * the text itself. Core checks it against the task's output shape either way,
 * so an answer that fits nothing is refused there, not guessed at here.
 */
function answerOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** The provider's own answer inside an SDK error, when the failure was one. */
function answerError(error: unknown): APICallError | undefined {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(last) ? last : undefined;
}

/**
 * Whether a failure is one another provider might not share: the provider
 * couldn't be reached (no answer at all), or answered with a status the SDK
 * itself retries (408, 409, 429 or 5xx). A refused key or a refused request
 * is not: the same content would be refused again, or the owner has a key to
 * fix, so it is never sent on to a second provider.
 */
function retryable(answer: APICallError | undefined): boolean {
  return answer?.statusCode === undefined || answer.isRetryable;
}

/**
 * A provider call's failure as the plugin's own error, naming the provider and
 * the status alone. The SDK's error carries the request it sent (the run's
 * input) and the body it got back, either of which can hold content or a
 * provider's echo of a key, so neither is kept, not even as the cause. An
 * error that is already the plugin's or core's (a refused key, a refused
 * address) is left as it is.
 *
 * A 401 or 403 is the provider refusing the key (revoked, mistyped, without
 * access), reported as such so the owner sees the key needs replacing; every
 * other failure says whether it is `retryable`, which is what decides a
 * fallback.
 */
function providerFailure(error: unknown, target: RoleTarget): NextlyError {
  if (NextlyError.is(error)) return error;
  const answer = answerError(error);
  const status = answer?.statusCode ?? null;
  const context = {
    provider: target.providerId,
    status,
    error: error instanceof Error ? error.name : typeof error,
  };
  if (status === 401 || status === 403) {
    return NextlyError.serviceUnavailable({
      publicMessage:
        "The AI provider refused its key: it may have been revoked or mistyped. Enter a working key.",
      logMessage: `@nextlyhq/plugin-ai: the provider "${target.providerId}" refused its key with status ${status}.`,
      logContext: { reason: "ai-provider-key-refused", ...context },
    });
  }
  return NextlyError.serviceUnavailable({
    publicMessage: "The AI provider couldn't answer.",
    logMessage: `@nextlyhq/plugin-ai: the provider "${target.providerId}" failed${status === null ? "" : ` with status ${status}`}.`,
    logContext: {
      reason: "ai-provider-failed",
      ...context,
      retryable: retryable(answer),
    },
  });
}

/** `call`'s result, its failure turned into {@link providerFailure}'s. */
async function calling<T>(
  target: RoleTarget,
  call: () => Promise<T>
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw providerFailure(error, target);
  }
}

/** `text`, its failure turned into {@link providerFailure}'s. */
async function* streamedFrom(
  target: RoleTarget,
  text: AsyncIterable<string>
): AsyncIterable<string> {
  try {
    yield* text;
  } catch (error) {
    throw providerFailure(error, target);
  }
}

/**
 * An embedding of `request`'s texts by the embedding role's model, or its
 * fallback where the first provider failed, with the provider and model
 * that answered: core is handed only the outcome, and the ledger needs to
 * know which of the two to price it at, as both may name one model.
 */
export async function embedAnswered(
  runtime: AIRuntime,
  request: AIProviderEmbedRequest,
  // The embedding role as the caller resolved and checked it, when it did.
  role?: ResolvedRole
): Promise<{
  outcome: AIProviderEmbedOutcome;
  answeredBy: { readonly provider: string; readonly model: string };
}> {
  const { result, answeredBy } = await runtime.call(
    "embedding",
    target =>
      calling(target, () =>
        embedMany({
          model: target.source.embeddingModel(target.model),
          values: [...request.texts],
          maxRetries: MAX_RETRIES,
          telemetry: SDK_TELEMETRY_OFF,
        })
      ),
    role
  );
  return {
    outcome: {
      vectors: result.embeddings,
      usage: {
        model: answeredBy.model,
        tokensIn: result.usage.tokens,
        tokensOut: 0,
        estimatedCostMicroUsd: null,
      },
    },
    answeredBy: { provider: answeredBy.provider, model: answeredBy.model },
  };
}

/**
 * The model call a run pipeline builds on: it sends a run's input, as JSON, to
 * the model the task's role is mapped to, and hands back the answer and its
 * usage. It knows nothing of the task's instructions, abilities or where its
 * result goes, so the package never runs a declared task through it: the
 * package's own tests use it to check providers, roles and the transport.
 */
export function directRunner(runtime: AIRuntime): AIRunner {
  return {
    // The role's model, or its fallback when the first provider fails; the
    // usage names the model that answered.
    run: async request => {
      const { result, answeredBy } = await runtime.call(
        request.task.role,
        target =>
          calling(target, () =>
            generateText({
              model: target.source.languageModel(target.model),
              prompt: JSON.stringify(request.input),
              maxRetries: MAX_RETRIES,
              telemetry: SDK_TELEMETRY_OFF,
            })
          )
      );
      return {
        output: answerOf(result.text),
        usage: usageOf(answeredBy.model, result.usage),
      };
    },
    // Started inside the promise, so a role with no model rejects the stream
    // as a run is rejected, rather than throwing before a promise exists. A
    // stream fails part-way through rather than at its start, so it has no
    // fallback here: what was already streamed can't be taken back.
    stream: request =>
      Promise.resolve().then(async () => {
        const target = await runtime.target(request.task.role);
        const result = streamText({
          model: target.source.languageModel(target.model),
          prompt: JSON.stringify(request.input),
          maxRetries: MAX_RETRIES,
          telemetry: SDK_TELEMETRY_OFF,
          // Given no handler, the SDK writes a failed stream's error to the
          // console, the body the provider answered (which can echo the key)
          // and the request it sent (the run's content) with it. The failure
          // already reaches the caller, without either, through the stream
          // and its usage below, so here it is dropped.
          onError: () => undefined,
        });
        return {
          text: streamedFrom(target, result.textStream),
          usage: Promise.resolve(result.usage).then(
            usage => usageOf(target.model, usage),
            (error: unknown) => {
              throw providerFailure(error, target);
            }
          ),
        };
      }),
    embed: async request => (await embedAnswered(runtime, request)).outcome,
  };
}

/**
 * The refusal a task's run or stream gets where the run pipeline doesn't
 * take it: a stream, which the pipeline doesn't run yet, or any run of a
 * runtime given this runner alone.
 */
function pipelineMissing(request: AIProviderRunRequest): NextlyError {
  const task = `${request.task.owner}/${request.task.name}`;
  return NextlyError.serviceUnavailable({
    publicMessage:
      "This AI task can't be run this way yet: this version of @nextlyhq/plugin-ai runs a task for its whole answer, and doesn't stream its text.",
    logMessage: `@nextlyhq/plugin-ai: the task "${task}" was refused, since no run pipeline takes it to give the model its instructions and handle its result.`,
    logContext: { reason: "ai-task-pipeline-missing", task },
  });
}

/**
 * A runner that refuses every task, naming the missing pipeline, and asks no
 * model: what the run pipeline answers a stream with, since it runs a task
 * for its whole answer only. Embedding runs no task, so it goes straight to
 * the embedding role's model.
 */
export function pipelinePendingRunner(runtime: AIRuntime): AIRunner {
  return {
    run: request => Promise.reject(pipelineMissing(request)),
    stream: request => Promise.reject(pipelineMissing(request)),
    embed: request => directRunner(runtime).embed(request),
  };
}

/**
 * The package's answer to core's "ai" capability. Status reports which roles
 * have a model; run, stream and embed go through the runtime's runner, so the
 * run pipeline can take them over without core or this object changing.
 */
export function createAIProvider(runtime: AIRuntime): AIProvider {
  return {
    permissions: AI_PERMISSION_REFS,
    // A role has a model when the config or the AI settings give it one.
    status: async (): Promise<AIProviderStatus> => {
      const roles = await runtime.roles();
      return {
        roles: Object.fromEntries(
          AI_MODEL_ROLES.map(role => [role, roles[role] !== undefined])
        ),
      };
    },
    run: request => runtime.runner.run(request),
    stream: request => runtime.runner.stream(request),
    embed: request => runtime.runner.embed(request),
    // Test my key, for core's `test`: core has decided the caller may
    // manage AI's settings before asking.
    test: request => testKeys(runtime, request),
    // The AI settings in summary, for core's status: core has decided the
    // caller may manage AI's settings before asking. Read from config and
    // the plugin's records; nothing is sent and no key is in it.
    settings: () => settingsSummary(runtime, settingsSiteOf(runtime)),
  };
}
