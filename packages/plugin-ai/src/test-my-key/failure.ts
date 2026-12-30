import { NextlyError } from "@nextlyhq/plugin-sdk";
import { APICallError, NoObjectGeneratedError, RetryError } from "ai";
import type { AIModelRole } from "nextly/ai-contract";
import { z } from "zod";

import type { KeySourceKind } from "../keys/store";
import type { ResolvedProvider } from "../options";
import { keyVariable, providerOrigin } from "../providers/catalog";

import { AI_TEST_CODES, type AITestCode } from "./codes";

/** A failed check as people read it: its code and what to do, in plain words. */
export interface CheckFailure {
  /** One of the test's codes; null for a failure no code names. */
  readonly code: AITestCode | null;
  readonly message: string;
}

/** What a failure is told about the check it ended. */
export interface FailedCheck {
  readonly provider: ResolvedProvider;
  readonly role: AIModelRole;
  readonly model: string;
  /** Where the provider's key came from, as the AI settings show it. */
  readonly keySource: KeySourceKind;
  /** Whether a key may be saved in the AI settings. */
  readonly storedKeys: boolean;
  /** Whether the check asked for a structured answer. */
  readonly structured: boolean;
  /** The check's time limit, in seconds. */
  readonly limitSeconds: number;
}

/** A string, kept only when it is one. */
const word = z.string().max(200).optional().catch(undefined);

/**
 * The parts of a provider's error body that say which failure it was:
 * OpenAI's `error.code` and `error.type`, Anthropic's `error.type`, Google's
 * `error.status` and its details' `reason`. Read to tell failures apart,
 * and never copied anywhere: a body can echo the key, or what was sent.
 */
const ERROR_FIELDS = z.object({
  code: z
    .union([z.string().max(200), z.number()])
    .optional()
    .catch(undefined),
  type: word,
  status: word,
  message: z.string().max(4_000).optional().catch(undefined),
  details: z
    .array(z.object({ reason: word }).catch({}))
    .max(20)
    .optional()
    .catch(undefined),
});
const ERROR_BODY = z.union([
  z.object({ error: ERROR_FIELDS }),
  z.array(z.object({ error: ERROR_FIELDS })).min(1),
]);

/** The body's error fields, lower-cased, and its message, for telling failures apart. */
function signalsOf(answer: APICallError): {
  words: ReadonlySet<string>;
  text: string;
} {
  let body: unknown;
  try {
    body = JSON.parse(answer.responseBody ?? "") as unknown;
  } catch {
    body = undefined;
  }
  const parsed = ERROR_BODY.safeParse(body);
  if (!parsed.success) return { words: new Set(), text: "" };
  const fields = Array.isArray(parsed.data)
    ? parsed.data[0]?.error
    : parsed.data.error;
  const words = [
    fields?.code,
    fields?.type,
    fields?.status,
    ...(fields?.details ?? []).map(detail => detail.reason),
  ]
    .filter(value => value !== undefined)
    .map(value => String(value).toLowerCase());
  return {
    words: new Set(words),
    text: (fields?.message ?? "").toLowerCase(),
  };
}

/** Whether any of `names` is among `words`. */
function has(words: ReadonlySet<string>, ...names: string[]): boolean {
  return names.some(name => words.has(name));
}

/** A failure with `code`. */
function failure(code: AITestCode, message: string): CheckFailure {
  return { code, message };
}

/** The key was refused, with where to fix it, by where the key came from. */
function keyRefused(at: FailedCheck): CheckFailure {
  const id = at.provider.id;
  const variable = keyVariable(at.provider);
  if (at.keySource === "stored") {
    return failure(
      "AI_KEY_REFUSED",
      `The key saved for "${id}" was refused. Enter it again in Settings › AI.`
    );
  }
  if (at.provider.kind === "bedrock") {
    return failure(
      "AI_KEY_REFUSED",
      `The credentials for "${id}" were refused. Check AWS_BEARER_TOKEN_BEDROCK, or the AWS credentials, where the site runs.`
    );
  }
  if (variable === null) {
    return failure(
      "AI_KEY_REFUSED",
      `"${id}" asks for a key, and none is set. Name the variable it is read from with apiKeyEnv in ai({ providers }).`
    );
  }
  return failure("AI_KEY_REFUSED", `The key was refused. Check ${variable}.`);
}

/** No key anywhere for a provider that needs one. */
export function keyMissing(
  provider: ResolvedProvider,
  storedKeys: boolean
): CheckFailure {
  const variable = keyVariable(provider) ?? "its key's variable";
  return failure(
    "AI_KEY_MISSING",
    `No key is set for "${provider.id}". Set ${variable} where the site runs${storedKeys ? ", or save one in Settings › AI" : ""}.`
  );
}

/** A saved key that no longer opens. */
export function keyUnreadable(provider: ResolvedProvider): CheckFailure {
  return failure(
    "AI_KEY_UNREADABLE",
    `The stored key for "${provider.id}" can't be read since the site secret changed. Enter it again in Settings › AI.`
  );
}

/** The provider couldn't be reached at all. */
function unreachable(at: FailedCheck): CheckFailure {
  return failure(
    "AI_PROVIDER_UNREACHABLE",
    `"${at.provider.id}" at ${providerOrigin(at.provider)} couldn't be reached. Check the address and that the site can reach it; on a deployed site, a private address needs security.pluginPrivateHosts.`
  );
}

/** The provider didn't answer in time. */
function timedOut(at: FailedCheck): CheckFailure {
  return failure(
    "AI_PROVIDER_TIMED_OUT",
    `"${at.provider.id}" didn't answer within ${at.limitSeconds} seconds. Test again later, or choose a faster model for the "${at.role}" role.`
  );
}

/** The model answered, but not in the shape asked. */
function structuredUnsupported(at: FailedCheck): CheckFailure {
  return failure(
    "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
    `The model "${at.model}" didn't answer in the shape asked. The "${at.role}" role needs structured output: choose a model that supports it.`
  );
}

/** The model answered about the tiny image without naming what it shows. */
function visionUnsupported(at: FailedCheck): CheckFailure {
  return failure(
    "AI_VISION_UNSUPPORTED",
    `The model "${at.model}" didn't name the colour of the tiny image it was sent, so it may not see images. The "${at.role}" role needs a model that takes images in: choose one in Settings › AI or in ai({ roles }).`
  );
}

/** The vision check's answer, refused by the check itself: it didn't name the image's colour. */
export const NOT_SEEN: unique symbol = Symbol("the image not seen");

/** The answer the check got, refused by the check itself: not in the shape asked. */
export const NOT_IN_SHAPE: unique symbol = Symbol("not in the shape asked");

/** A failure of the provider's own answer, told apart by its status and its body's error fields. */
function answerFailure(answer: APICallError, at: FailedCheck): CheckFailure {
  const status = answer.statusCode;
  if (status === undefined) return unreachable(at);
  const { words, text } = signalsOf(answer);
  const id = at.provider.id;
  if (has(words, "insufficient_quota", "billing_error")) {
    return failure(
      "AI_PROVIDER_QUOTA_USED_UP",
      "The provider says the account has no credit left. Check its billing."
    );
  }
  if (
    status === 401 ||
    has(
      words,
      "invalid_api_key",
      "authentication_error",
      "api_key_invalid",
      "unauthenticated"
    )
  ) {
    return keyRefused(at);
  }
  if (
    status === 429 ||
    has(words, "rate_limit_exceeded", "rate_limit_error", "resource_exhausted")
  ) {
    return failure(
      "AI_RATE_LIMITED",
      `"${id}" is limiting requests from this key. Wait a minute and test again, or check the account's limits.`
    );
  }
  if (
    status === 403 ||
    has(words, "permission_error", "permission_denied", "model_not_allowed")
  ) {
    return failure(
      "AI_MODEL_NO_ACCESS",
      `The key for "${id}" may not use the model "${at.model}". Give it access in the provider's account, or choose another model for the "${at.role}" role.`
    );
  }
  if (
    status === 404 ||
    has(words, "model_not_found", "not_found_error", "not_found")
  ) {
    return failure(
      "AI_MODEL_UNKNOWN",
      `"${id}" doesn't know the model "${at.model}" the "${at.role}" role names. Check the model's name in Settings › AI or in ai({ roles }).`
    );
  }
  if (
    at.structured &&
    status === 400 &&
    /response_format|json_schema|structured|json mode/.test(text)
  ) {
    return structuredUnsupported(at);
  }
  if (status === 408) return timedOut(at);
  if (status >= 400 && status < 500) {
    return failure(
      "AI_PROVIDER_REFUSED",
      `"${id}" refused the "${at.role}" role's request (status ${status}). Check the model the role names.`
    );
  }
  return failure(
    "AI_PROVIDER_FAILED",
    `"${id}" failed to answer (status ${status}). Test again later.`
  );
}

/** Whether `code` is one of the test's own, so a check may carry it. */
function isTestCode(code: string): code is AITestCode {
  return (AI_TEST_CODES as readonly string[]).includes(code);
}

/** A failure the plugin or core threw, read by its code and reason. */
function nextlyFailure(error: NextlyError, at: FailedCheck): CheckFailure {
  const reason = error.logContext?.["reason"];
  const code = String(error.code);
  if (code === "AI_BUDGET_USED_UP" || code === "AI_MODEL_NOT_PRICED") {
    // Their own message: which budget, when it starts again, and that
    // nothing was sent; or which model needs a price.
    return { code, message: error.publicMessage };
  }
  if (reason === "ai-provider-key-missing") {
    return keyMissing(at.provider, at.storedKeys);
  }
  if (reason === "ai-provider-key-unreadable")
    return keyUnreadable(at.provider);
  if (reason === "ai-provider-unreachable") {
    // The plugin transport's own deadline is a timeout; any other refusal
    // (an address it won't reach) is the address.
    return error.logContext?.["refusedBecause"] === "outbound-deadline-exceeded"
      ? timedOut(at)
      : unreachable(at);
  }
  // Anything else in its own words, with its code where it is one of the
  // test's: an AI settings row that can't be read, a run's own refusal.
  return { code: isTestCode(code) ? code : null, message: error.publicMessage };
}

/**
 * Why a check failed, in plain words and with its code: told apart by the
 * provider's status and the error fields of its body, or by the plugin's own
 * reason. The message names the provider, the model, the role, the variable
 * a key is read from and the provider's address at most: never anything the
 * provider answered, which can echo the key.
 */
export function failureOf(
  error: unknown,
  at: FailedCheck,
  timed: boolean
): CheckFailure {
  if (timed) return timedOut(at);
  if (error === NOT_SEEN) return visionUnsupported(at);
  if (error === NOT_IN_SHAPE || NoObjectGeneratedError.isInstance(error)) {
    return structuredUnsupported(at);
  }
  if (NextlyError.is(error)) return nextlyFailure(error, at);
  const last = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(last)) return answerFailure(last, at);
  return failure(
    "AI_PROVIDER_FAILED",
    `"${at.provider.id}" failed to answer the "${at.role}" role's check. Test again later.`
  );
}
