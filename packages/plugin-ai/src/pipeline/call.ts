import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { Span, Tracer } from "@opentelemetry/api";
import { APICallError, generateText, RetryError } from "ai";

import type { AIRuntime, RoleTarget } from "../runtime";

import {
  providerFailed,
  providerRefused,
  providerTimedOut,
  providerUnreachable,
  type FailedCall,
} from "./errors";
import { endCallSpan, startCallSpan, type CallOutcome } from "./spans";
import type { ModelAnswer, ModelRequest, PipelineRun } from "./types";

/** How long one try may take, how many times a failed try is retried, and the wait before a retry. */
export interface CallLimits {
  /**
   * Each try's time limit. Core's plugin transport also stops a request at
   * its own limit (30 seconds unless the plugin declares a longer one), and
   * whichever comes first ends the try; either is counted as a timeout.
   */
  readonly perAttemptMs: number;
  /** Retries after the first try: at most two. */
  readonly retries: number;
  /** The wait before the first retry, doubled before the second. */
  readonly retryWaitMs: number;
}

/**
 * The limits a run's call keeps. A minute a try is room for a long answer
 * from a slow model; three tries of it stay inside the five minutes a
 * hosted function is commonly given. Raised here, in one place.
 */
export const CALL_LIMITS: CallLimits = {
  perAttemptMs: 60_000,
  retries: 2,
  retryWaitMs: 1_000,
};

/** The reason a try's own time limit aborts it with. */
const TIMED_OUT = "the try ran past its time limit";

/**
 * How one failed try failed, and whether another try might not meet the same
 * failure: a timeout, no connection at all, or a provider answering that it
 * is busy or failing (408, 409, 429, 5xx, the statuses the AI SDK itself
 * marks retryable) might pass; a refused key (401, 403), a refused request
 * (another 4xx), a transport that refuses the address, or an answer the SDK
 * couldn't read would fail the same way again, so they are never retried.
 */
interface Failure {
  readonly outcome: Exclude<CallOutcome, "answered">;
  readonly retry: boolean;
  readonly status: number | null;
  readonly keyRefused: boolean;
}

/** The provider's own answer inside an SDK error, when the failure was one. */
function answerError(error: unknown): APICallError | undefined {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(last) ? last : undefined;
}

/**
 * How `error` failed, or undefined when it isn't the provider failing (a key
 * that is missing or can't be opened, a role with no model): those are the
 * site's to fix and pass through as they are.
 */
function failureOf(error: unknown, timedOut: boolean): Failure | undefined {
  const none = { status: null, keyRefused: false } as const;
  if (timedOut) return { outcome: "timed-out", retry: true, ...none };
  if (NextlyError.is(error)) {
    if (error.logContext?.["reason"] !== "ai-provider-unreachable") {
      return undefined;
    }
    // Core's transport refused the request: its own deadline is a timeout,
    // anything else (a host not declared, an address inside the network)
    // is refused the same way however often it is asked.
    return error.logContext["refusedBecause"] === "outbound-deadline-exceeded"
      ? { outcome: "timed-out", retry: true, ...none }
      : { outcome: "unreachable", retry: false, ...none };
  }
  const answer = answerError(error);
  if (answer === undefined) {
    return { outcome: "failed", retry: false, ...none };
  }
  const status = answer.statusCode ?? null;
  if (status === null) {
    return { outcome: "unreachable", retry: answer.isRetryable, ...none };
  }
  if (status === 401 || status === 403) {
    return { outcome: "refused", retry: false, status, keyRefused: true };
  }
  if (answer.isRetryable) {
    return { outcome: "failed", retry: true, status, keyRefused: false };
  }
  return {
    outcome: status >= 400 && status < 500 ? "refused" : "failed",
    retry: false,
    status,
    keyRefused: false,
  };
}

/**
 * A provider's last failure, thrown to the role's fallback. Its reason is
 * the one the fallback reads (unreachable, or failed and retryable), so a
 * provider that timed out, couldn't be reached or kept failing hands over to
 * the role's fallback where there is one, and a refusal never does. It names
 * the provider and the status alone: the SDK's error, which holds what was
 * sent and the body that came back, is never kept, not even as the cause.
 */
function attemptsFailed(
  target: RoleTarget,
  failure: Failure,
  attempts: number
): NextlyError {
  const reason =
    failure.outcome === "unreachable"
      ? "ai-provider-unreachable"
      : failure.keyRefused
        ? "ai-provider-key-refused"
        : "ai-provider-failed";
  return NextlyError.serviceUnavailable({
    publicMessage: "The AI provider couldn't answer.",
    logContext: {
      reason,
      retryable: failure.outcome !== "refused" && failure.retry,
      provider: target.providerId,
      failure,
      attempts,
    },
  });
}

/** Resolves after `ms`. */
function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * One provider asked up to `1 + retries` times, each try stopped at its time
 * limit by a signal of its own and given a span inside the run's. The AI
 * SDK's own retries are off, so these are the only ones, and the role's
 * fallback, which comes after them, is the only other provider asked.
 */
async function tries(
  target: RoleTarget,
  request: ModelRequest,
  limits: CallLimits,
  tracer: Tracer,
  span: Span
) {
  for (let attempt = 1; ; attempt += 1) {
    const callSpan = startCallSpan(
      tracer,
      span,
      { provider: target.providerId, model: target.model },
      attempt
    );
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DOMException(TIMED_OUT, "TimeoutError")),
      limits.perAttemptMs
    );
    try {
      const result = await generateText({
        model: target.source.languageModel(target.model),
        instructions: request.instructions,
        messages: [{ role: "user", content: request.data }],
        maxRetries: 0,
        abortSignal: controller.signal,
      });
      endCallSpan(callSpan, "answered");
      return result;
    } catch (error) {
      const failure = failureOf(error, controller.signal.aborted);
      endCallSpan(callSpan, failure?.outcome ?? "failed");
      if (failure === undefined) throw error;
      if (!failure.retry || attempt > limits.retries) {
        throw attemptsFailed(target, failure, attempt);
      }
    } finally {
      clearTimeout(timer);
    }
    await wait(limits.retryWaitMs * 2 ** (attempt - 1));
  }
}

/** The run's failure as people read it, from the last provider's failure. */
function runFailed(
  error: unknown,
  run: PipelineRun,
  limits: CallLimits
): unknown {
  if (!NextlyError.is(error)) return error;
  const failure = error.logContext?.["failure"] as Failure | undefined;
  const provider = error.logContext?.["provider"];
  const attempts = error.logContext?.["attempts"];
  if (
    failure === undefined ||
    typeof provider !== "string" ||
    typeof attempts !== "number"
  ) {
    return error;
  }
  const call: FailedCall = { provider, role: run.role.role };
  switch (failure.outcome) {
    case "timed-out":
      return providerTimedOut(call, limits.perAttemptMs, attempts);
    case "unreachable":
      return providerUnreachable(call, attempts);
    case "refused":
      return providerRefused(call, failure.status, failure.keyRefused);
    case "failed":
      return providerFailed(call, failure.status, attempts);
  }
}

/**
 * The call step: the request sent to the model the task's role is mapped
 * to, with a time limit and at most two retries, then to the role's fallback
 * when the first provider timed out, couldn't be reached or kept failing.
 * The request carries the two parts and nothing else: no tools, so the
 * model can only answer.
 */
export async function callModel(
  runtime: AIRuntime,
  run: PipelineRun,
  request: ModelRequest,
  limits: CallLimits,
  tracer: Tracer,
  span: Span
): Promise<ModelAnswer> {
  try {
    const { result, answeredBy } = await runtime.call(run.role.role, target =>
      tries(target, request, limits, tracer, span)
    );
    return {
      text: result.text,
      usage: {
        model: answeredBy.model,
        tokensIn: result.usage.inputTokens ?? 0,
        tokensOut: result.usage.outputTokens ?? 0,
        estimatedCostMicroUsd: null,
      },
      answeredBy,
    };
  } catch (error) {
    throw runFailed(error, run, limits);
  }
}
