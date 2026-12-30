import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { Span, Tracer } from "@opentelemetry/api";
import {
  APICallError,
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  RetryError,
  type JSONSchema7,
} from "ai";
import type { AIProviderRunRequest } from "nextly/ai-contract";

import { SDK_TELEMETRY_OFF } from "../providers/sdk-telemetry";
import type { AIRuntime, RoleTarget } from "../runtime";

import { answerOf } from "./answer";
import {
  callerNoLongerStands,
  callerNotRecheckable,
  providerFailed,
  providerRefused,
  providerTimedOut,
  providerUnreachable,
  type FailedCall,
} from "./errors";
import { endCallSpan, startCallSpan, type CallOutcome } from "./spans";
import type { ModelAnswer, ModelRequest, PipelineRun } from "./types";

/** How long the call and each try may take, how often a try is retried, and the wait before a retry. */
export interface CallLimits {
  /**
   * Each try's own time limit. Core's plugin transport also stops a request
   * at its own limit (30 seconds unless the plugin declares a longer one),
   * and whichever comes first ends the try; either is counted as a timeout.
   */
  readonly perAttemptMs: number;
  /**
   * The whole run's deadline, counted from its start, every try and the
   * role's fallback included. A try's limit is the smaller of its own and
   * what is left of this.
   */
  readonly runMs: number;
  /** No try, retry or fallback starts with less than this left of the deadline. */
  readonly minAttemptMs: number;
  /** Retries after the first try: at most two. */
  readonly retries: number;
  /** The wait before the first retry, doubled before the second. */
  readonly retryWaitMs: number;
}

/**
 * The limits a run's call keeps, raised here in one place. A minute a try is
 * room for a long answer from a slow model. Two and a half minutes for the
 * whole call keeps a run, with its reads before and its record after, well
 * inside the five minutes a hosted function is commonly given, however many
 * tries and fallbacks it would otherwise take; a try with under ten seconds
 * left would rarely get an answer, so none starts.
 */
export const CALL_LIMITS: CallLimits = {
  perAttemptMs: 60_000,
  runMs: 150_000,
  minAttemptMs: 10_000,
  retries: 2,
  retryWaitMs: 1_000,
};

/**
 * How long the whole call may take, from the run's start: the pipeline's own
 * limit, or the caller's `deadlineMs` where it asked for less. Never more
 * than the pipeline's limit, whatever was asked, so a caller can only
 * shorten a run.
 */
export function runDeadlineMs(
  request: Pick<AIProviderRunRequest, "deadlineMs">,
  limits: Pick<CallLimits, "runMs">
): number {
  const asked = request.deadlineMs;
  return typeof asked === "number" && Number.isFinite(asked) && asked > 0
    ? Math.min(asked, limits.runMs)
    : limits.runMs;
}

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

/**
 * The structured-output part of a request that has one: the shape core
 * describes as JSON Schema, with no validator of its own, so the SDK only
 * reads the answer as JSON and core's check of the task's shape is the one
 * that judges it. A copy, since core hands the schema over frozen and a
 * provider may adjust what it sends.
 */
function structuredOutput(request: ModelRequest) {
  return request.shape === undefined
    ? {}
    : {
        output: Output.object({
          schema: jsonSchema(structuredClone(request.shape) as JSONSchema7),
        }),
      };
}

/**
 * The answer's size cap, where a budget priced the run at it: the AI SDK's
 * `maxOutputTokens`, which each provider sends as its own maximum. None
 * otherwise, so the provider's own limit applies.
 */
function outputCap(request: ModelRequest) {
  return request.maxOutputTokens === undefined
    ? {}
    : { maxOutputTokens: request.maxOutputTokens };
}

/** The call's deadline, and the last provider failure, shared by the role's providers. */
interface CallClock {
  readonly deadline: number;
  /** The last provider's failure, thrown when the fallback has no time to start. */
  last?: NextlyError;
}

/** What one try came back with: the answer read and what it used. */
interface Answered {
  readonly answer: unknown;
  readonly usage: { inputTokens?: number; outputTokens?: number };
}

/**
 * One try at `target`, stopped at `limitMs` by a signal of its own and given
 * a span inside the run's. Settles with the answer, or with how it failed;
 * an error that isn't the provider failing (a key missing or unreadable) is
 * thrown as it is.
 */
async function oneTry(
  target: RoleTarget,
  request: ModelRequest,
  limitMs: number,
  callSpan: Span
): Promise<{ answered: Answered } | { failure: Failure }> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException(TIMED_OUT, "TimeoutError")),
    limitMs
  );
  // How the try ended, settled once and then given to its span once,
  // whatever path settles it.
  let ended: { answered: Answered } | { failure: Failure } | undefined;
  try {
    const result = await generateText({
      model: target.source.languageModel(target.model),
      instructions: request.instructions,
      messages: [{ role: "user", content: request.data }],
      maxRetries: 0,
      telemetry: SDK_TELEMETRY_OFF,
      abortSignal: controller.signal,
      ...outputCap(request),
      ...structuredOutput(request),
    });
    ended = {
      answered: {
        answer:
          request.shape === undefined ? answerOf(result.text) : result.output,
        usage: result.usage,
      },
    };
    return ended;
  } catch (error) {
    // A structured answer the SDK couldn't read as JSON is still an answer,
    // and what it cost is known: it goes back as text for core's check to
    // refuse, with its usage, rather than as a provider failure.
    if (NoObjectGeneratedError.isInstance(error)) {
      ended = {
        answered: {
          answer: answerOf(error.text ?? ""),
          usage: error.usage ?? {},
        },
      };
      return ended;
    }
    const failure = failureOf(error, controller.signal.aborted);
    if (failure === undefined) throw error;
    ended = { failure };
    return ended;
  } finally {
    clearTimeout(timer);
    endCallSpan(
      callSpan,
      ended === undefined
        ? "failed"
        : "answered" in ended
          ? "answered"
          : ended.failure.outcome
    );
  }
}

/**
 * One provider asked up to `1 + retries` times, each try's limit the smaller
 * of its own and what is left of the deadline. The AI SDK's own retries are
 * off, so these are the only ones, and the role's fallback, which comes after
 * them, is the only other provider asked. No try starts with less than the
 * minimum left: the run ends with the failure it has, the last provider's
 * when this is the fallback.
 */
async function tries(
  run: PipelineRun,
  target: RoleTarget,
  request: ModelRequest,
  limits: CallLimits,
  clock: CallClock,
  tracer: Tracer,
  span: Span
): Promise<Answered> {
  const left = () => clock.deadline - Date.now();
  if (left() < limits.minAttemptMs) throw clock.last ?? outOfTime(target);
  // The failure of this provider's last try, which ends the call when no
  // further try may start.
  let previous: Failure | undefined;
  for (let attempt = 1; ; attempt += 1) {
    await callerStillStands(run);
    // The caller check takes time of its own, and a retry's wait can end
    // late, so what is left is read again before anything is sent: no try
    // starts with under the minimum left, however it got there.
    if (left() < limits.minAttemptMs) {
      if (previous !== undefined) {
        clock.last = attemptsFailed(target, previous, attempt - 1);
      }
      throw clock.last ?? outOfTime(target);
    }
    const outcome = await oneTry(
      target,
      request,
      Math.min(limits.perAttemptMs, left()),
      startCallSpan(
        tracer,
        span,
        { provider: target.providerId, model: target.model },
        attempt
      )
    );
    if ("answered" in outcome) return outcome.answered;
    previous = outcome.failure;
    const wait = limits.retryWaitMs * 2 ** (attempt - 1);
    if (
      !outcome.failure.retry ||
      attempt > limits.retries ||
      left() - wait < limits.minAttemptMs
    ) {
      clock.last = attemptsFailed(target, outcome.failure, attempt);
      throw clock.last;
    }
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

/** The reason core refuses a run's caller who no longer stands. */
const CALLER_FELL = "ai-run-caller-no-longer-stands";

/**
 * Asks core again whether the run's caller still stands, before a model
 * call: the first try, each retry and the role's fallback, since a key can
 * be revoked, or an account closed, while a run waits on a provider. Once
 * they don't, nothing more is sent, and the run fails; the refusal is never
 * a provider's failure, so no retry or fallback follows it. Core asks the
 * same once before handing the run over, and before each of its reads.
 */
async function callerStillStands(run: PipelineRun): Promise<void> {
  const request = run.request;
  if (request.recheckCaller === undefined) {
    throw callerNotRecheckable(`${run.task.owner}/${run.task.name}`);
  }
  try {
    await request.recheckCaller();
  } catch (error) {
    if (NextlyError.is(error) && error.logContext?.["reason"] === CALLER_FELL) {
      throw callerNoLongerStands(`${run.task.owner}/${run.task.name}`);
    }
    throw error;
  }
}

/** The failure of a provider the deadline left no time to ask at all. */
function outOfTime(target: RoleTarget): NextlyError {
  return attemptsFailed(
    target,
    { outcome: "timed-out", retry: false, status: null, keyRefused: false },
    0
  );
}

/** The run's failure as people read it, from the last provider's failure. */
function runFailed(error: unknown, run: PipelineRun): unknown {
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
      return providerTimedOut(call, attempts);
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
 * when the first provider timed out, couldn't be reached or kept failing,
 * all inside one deadline that starts with the run, so the reads before the
 * call count against it too.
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
  const clock: CallClock = {
    deadline: run.startedAt + runDeadlineMs(run.request, limits),
  };
  try {
    // The role as the run resolved it, the one its budget was checked
    // against: a role saved again since doesn't send the run elsewhere.
    const { result, answeredBy } = await runtime.call(
      run.role.role,
      target => tries(run, target, request, limits, clock, tracer, span),
      run.role
    );
    return {
      answer: result.answer,
      usage: {
        model: answeredBy.model,
        tokensIn: result.usage.inputTokens ?? 0,
        tokensOut: result.usage.outputTokens ?? 0,
        estimatedCostMicroUsd: null,
      },
      answeredBy,
    };
  } catch (error) {
    throw runFailed(error, run);
  }
}
