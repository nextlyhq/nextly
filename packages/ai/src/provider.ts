import { embedMany, generateText, streamText } from "ai";
import {
  AI_MODEL_ROLES,
  type AIProvider,
  type AIProviderStatus,
  type AIRunUsage,
} from "nextly/ai-contract";

import { AI_PERMISSION_REFS } from "./permissions";
import type { AIRunner, AIRuntime } from "./runtime";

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

/**
 * The runner the package starts with: it sends a run's input, as JSON, to the
 * model the task's role is mapped to, and hands back the answer and its usage.
 * The full request, with the task's instructions and declared fields only, is
 * the run pipeline's, which replaces this through `useRunner`.
 */
export function directRunner(runtime: AIRuntime): AIRunner {
  return {
    run: async request => {
      const target = runtime.target(request.task.role);
      const result = await generateText({
        model: target.source.languageModel(target.model),
        prompt: JSON.stringify(request.input),
        maxRetries: MAX_RETRIES,
      });
      return {
        output: answerOf(result.text),
        usage: usageOf(target.model, result.usage),
      };
    },
    // Started inside the promise, so a role with no model rejects the stream
    // as a run is rejected, rather than throwing before a promise exists.
    stream: request =>
      Promise.resolve().then(() => {
        const target = runtime.target(request.task.role);
        const result = streamText({
          model: target.source.languageModel(target.model),
          prompt: JSON.stringify(request.input),
          maxRetries: MAX_RETRIES,
        });
        return {
          text: result.textStream,
          usage: Promise.resolve(result.usage).then(usage =>
            usageOf(target.model, usage)
          ),
        };
      }),
    embed: async request => {
      const target = runtime.target("embedding");
      const result = await embedMany({
        model: target.source.embeddingModel(target.model),
        values: [...request.texts],
        maxRetries: MAX_RETRIES,
      });
      return {
        vectors: result.embeddings,
        usage: {
          model: target.model,
          tokensIn: result.usage.tokens,
          tokensOut: 0,
          estimatedCostMicroUsd: null,
        },
      };
    },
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
    status: (): AIProviderStatus => ({
      roles: Object.fromEntries(
        AI_MODEL_ROLES.map(role => [
          role,
          runtime.roleModel(role) !== undefined,
        ])
      ),
    }),
    run: request => runtime.runner.run(request),
    stream: request => runtime.runner.stream(request),
    embed: request => runtime.runner.embed(request),
  };
}
