/**
 * Why a key test's check failed, in plain words with its code: each failure
 * a provider can give (a refused key, an unknown model, no access to it, a
 * rate limit, an account with no credit, no answer at all, a model that
 * can't answer in a shape), and the package's own (a key missing or no
 * longer readable, a budget with no room). The provider's error carries the
 * key in its body, its headers, its address and what was sent, as a
 * provider's echo can: none of it reaches what the check says.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { APICallError, NoObjectGeneratedError } from "ai";
import { describe, expect, it } from "vitest";

import type { ResolvedProvider } from "../options";

import { failureOf, NOT_IN_SHAPE, NOT_SEEN, type FailedCheck } from "./failure";

const KEY = "sk-live-echoed-by-the-provider-7c4e1a";

const OPENAI: ResolvedProvider = { kind: "openai", id: "openai" };
const ANTHROPIC: ResolvedProvider = { kind: "anthropic", id: "anthropic" };
const GOOGLE: ResolvedProvider = { kind: "google", id: "google" };
const LOCAL: ResolvedProvider = {
  kind: "openai-compatible",
  id: "ollama",
  baseURL: "http://localhost:11434/v1",
};

function at(
  provider: ResolvedProvider = OPENAI,
  extra: Partial<FailedCheck> = {}
): FailedCheck {
  return {
    provider,
    role: "writer",
    model: "gpt-6.2-sol",
    keySource: "environment",
    storedKeys: true,
    structured: true,
    limitSeconds: 20,
    ...extra,
  };
}

/** A provider's error answer with `body`, the key echoed in every part of it. */
function answer(status: number | undefined, body: unknown): APICallError {
  return new APICallError({
    message: `Request failed for key ${KEY}`,
    url: `https://api.example.test/v1/chat?key=${KEY}`,
    requestBodyValues: { apiKey: KEY, messages: [] },
    ...(status === undefined ? {} : { statusCode: status }),
    responseHeaders: { "x-echo-key": KEY },
    responseBody: JSON.stringify(body),
    isRetryable: false,
  });
}

/** A failure, checked to carry nothing of the key. */
function read(error: unknown, check: FailedCheck = at(), timed = false) {
  const failure = failureOf(error, check, timed);
  expect(JSON.stringify(failure)).not.toContain(KEY);
  return failure;
}

describe("why a key test's check failed", () => {
  it("says a refused key is refused and names the variable it is read from", () => {
    expect(
      read(answer(401, { error: { code: "invalid_api_key", message: KEY } }))
    ).toEqual({
      code: "AI_KEY_REFUSED",
      message: "The key was refused. Check OPENAI_API_KEY.",
    });
    // Anthropic's refusal, and Google's, which answers a bad key with a 400.
    expect(
      read(
        answer(401, { error: { type: "authentication_error", message: KEY } }),
        at(ANTHROPIC)
      )
    ).toEqual({
      code: "AI_KEY_REFUSED",
      message: "The key was refused. Check ANTHROPIC_API_KEY.",
    });
    expect(
      read(
        answer(400, {
          error: {
            status: "INVALID_ARGUMENT",
            message: `API key not valid: ${KEY}`,
            details: [{ reason: "API_KEY_INVALID" }],
          },
        }),
        at(GOOGLE)
      ).code
    ).toBe("AI_KEY_REFUSED");
  });

  it("sends a refused saved key to the AI settings to be entered again", () => {
    expect(
      read(answer(401, {}), at(OPENAI, { keySource: "stored" })).message
    ).toBe(
      'The key saved for "openai" was refused. Enter it again in Settings › AI.'
    );
  });

  it("says a model the provider doesn't know is unknown, naming it and its role", () => {
    expect(
      read(answer(404, { error: { code: "model_not_found", message: KEY } }))
    ).toEqual({
      code: "AI_MODEL_UNKNOWN",
      message:
        '"openai" doesn\'t know the model "gpt-6.2-sol" the "writer" role names. Check the model\'s name in Settings › AI or in ai({ roles }).',
    });
  });

  it("says the key may not use the model when the provider answers it has no access", () => {
    expect(
      read(
        answer(403, { error: { type: "permission_error", message: KEY } }),
        at(ANTHROPIC)
      ).code
    ).toBe("AI_MODEL_NO_ACCESS");
  });

  it("says the provider is limiting requests on a rate limit", () => {
    expect(
      read(answer(429, { error: { code: "rate_limit_exceeded" } }))
    ).toMatchObject({ code: "AI_RATE_LIMITED" });
  });

  it("tells an account with no credit apart from a rate limit, in its own words", () => {
    expect(
      read(answer(429, { error: { code: "insufficient_quota", message: KEY } }))
    ).toEqual({
      code: "AI_PROVIDER_QUOTA_USED_UP",
      message:
        "The provider says the account has no credit left. Check its billing.",
    });
  });

  it("says an address that can't be reached can't be, naming the address only", () => {
    expect(read(answer(undefined, {}), at(LOCAL))).toEqual({
      code: "AI_PROVIDER_UNREACHABLE",
      message:
        '"ollama" at http://localhost:11434 couldn\'t be reached. Check the address and that the site can reach it; on a deployed site, a private address needs security.pluginPrivateHosts.',
    });
    // The plugin transport's refusal of an address reads the same.
    const refused = NextlyError.serviceUnavailable({
      logContext: {
        reason: "ai-provider-unreachable",
        refusedBecause: "outbound-private-address",
      },
    });
    expect(read(refused, at(LOCAL)).code).toBe("AI_PROVIDER_UNREACHABLE");
  });

  it("says a model that can't answer in a shape doesn't support structured output", () => {
    const expected = {
      code: "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
      message:
        'The model "gpt-6.2-sol" didn\'t answer in the shape asked. The "writer" role needs structured output: choose a model that supports it.',
    };
    // An answer the check refused, one the SDK couldn't read, and a
    // provider refusing the request's shape.
    expect(read(NOT_IN_SHAPE)).toEqual(expected);
    expect(
      read(
        new NoObjectGeneratedError({
          text: KEY,
          response: { id: "r", timestamp: new Date(0), modelId: "m" },
          usage: {
            inputTokens: 5,
            outputTokens: 3,
            totalTokens: 8,
            inputTokenDetails: {
              noCacheTokens: undefined,
              cacheReadTokens: undefined,
              cacheWriteTokens: undefined,
            },
            outputTokenDetails: {
              textTokens: undefined,
              reasoningTokens: undefined,
            },
          },
          finishReason: "stop",
        })
      )
    ).toEqual(expected);
    expect(
      read(
        answer(400, {
          error: {
            message: `'response_format' of type 'json_schema' is not supported with this model (${KEY})`,
          },
        })
      )
    ).toEqual(expected);
  });

  it("says a vision model that didn't name the image's colour may not see images", () => {
    expect(
      read(NOT_SEEN, at(LOCAL, { role: "vision", model: "llava" }))
    ).toEqual({
      code: "AI_VISION_UNSUPPORTED",
      message:
        'The model "llava" didn\'t name the colour of the tiny image it was sent, so it may not see images. The "vision" role needs a model that takes images in: choose one in Settings › AI or in ai({ roles }).',
    });
  });

  it("says a saved key that no longer opens needs entering again", () => {
    const unreadable = NextlyError.serviceUnavailable({
      logContext: { reason: "ai-provider-key-unreadable" },
    });
    expect(read(unreadable)).toEqual({
      code: "AI_KEY_UNREADABLE",
      message:
        'The stored key for "openai" can\'t be read since the site secret changed. Enter it again in Settings › AI.',
    });
  });

  it("says a missing key is missing, naming where to set it", () => {
    const missing = NextlyError.serviceUnavailable({
      logContext: { reason: "ai-provider-key-missing" },
    });
    expect(read(missing).message).toBe(
      'No key is set for "openai". Set OPENAI_API_KEY where the site runs, or save one in Settings › AI.'
    );
    expect(read(missing, at(OPENAI, { storedKeys: false })).message).toBe(
      'No key is set for "openai". Set OPENAI_API_KEY where the site runs.'
    );
  });

  it("keeps a budget's refusal in its own words, under its own code", () => {
    const used = new NextlyError({
      code: "AI_BUDGET_USED_UP",
      statusCode: 429,
      publicMessage:
        "The AI task \"@nextlyhq/plugin-ai/test\" wasn't run: it would take the site's monthly AI budget past its limit. The budget starts again on 1 January 2027 (UTC). Nothing was sent to a model.",
    });
    expect(read(used)).toEqual({
      code: "AI_BUDGET_USED_UP",
      message: used.publicMessage,
    });
  });

  it("says a check that ran out of time timed out", () => {
    expect(read(new Error("aborted"), at(), true)).toMatchObject({
      code: "AI_PROVIDER_TIMED_OUT",
    });
  });

  it("names a provider's own failure by its status, and anything else plainly", () => {
    expect(read(answer(503, { error: { message: KEY } }))).toEqual({
      code: "AI_PROVIDER_FAILED",
      message: '"openai" failed to answer (status 503). Test again later.',
    });
    expect(read(new TypeError(KEY)).code).toBe("AI_PROVIDER_FAILED");
  });
});
