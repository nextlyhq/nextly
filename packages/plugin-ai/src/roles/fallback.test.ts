/**
 * A role's fallback is asked only when the first provider fails or can't
 * be reached, and the answer names the model that gave it.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { withFallback } from "./fallback";
import type { ResolvedRole } from "./resolve";

const role: ResolvedRole = {
  role: "writer",
  provider: "first",
  model: "m1",
  tested: "known",
  setIn: "config",
  fallback: { provider: "second", model: "m2", tested: "known" },
};

function failing(
  reason: string,
  context: Record<string, unknown> = {}
): NextlyError {
  return NextlyError.serviceUnavailable({ logContext: { reason, ...context } });
}

/** The failures a fallback answers: unreachable, or a status the SDK retries. */
const ANSWERED: [string, NextlyError][] = [
  ["unreachable", failing("ai-provider-unreachable")],
  [
    "no answer",
    failing("ai-provider-failed", { status: null, retryable: true }),
  ],
  ["503", failing("ai-provider-failed", { status: 503, retryable: true })],
  ["429", failing("ai-provider-failed", { status: 429, retryable: true })],
];

/** The failures it never answers: the site's own to fix. */
const NOT_ANSWERED: [string, NextlyError][] = [
  ["a refused key (401)", failing("ai-provider-key-refused", { status: 401 })],
  ["a refused key (403)", failing("ai-provider-key-refused", { status: 403 })],
  [
    "a refused request (400)",
    failing("ai-provider-failed", { status: 400, retryable: false }),
  ],
  [
    "a refused request (404)",
    failing("ai-provider-failed", { status: 404, retryable: false }),
  ],
  ["a missing key", failing("ai-provider-key-missing")],
  ["an unreadable key", failing("ai-provider-key-unreadable")],
  ["anything else", failing("other")],
];

describe("a fallback", () => {
  it.each(ANSWERED)(
    "answers when the first provider fails (%s), naming the model that answered",
    async (_what, failure) => {
      const onFallback = vi.fn();
      const asked: string[] = [];
      const answered = await withFallback(
        role,
        target => {
          asked.push(target.provider);
          return target.provider === "first"
            ? Promise.reject(failure)
            : Promise.resolve("from the second");
        },
        onFallback
      );
      expect(asked).toEqual(["first", "second"]);
      expect(answered).toEqual({
        result: "from the second",
        answeredBy: role.fallback,
        fellBack: true,
      });
      expect(onFallback).toHaveBeenCalledWith(role, role.fallback);
    }
  );

  it("isn't asked when the first provider answers", async () => {
    const asked: string[] = [];
    const answered = await withFallback(
      role,
      target => {
        asked.push(target.provider);
        return Promise.resolve("from the first");
      },
      vi.fn()
    );
    expect(asked).toEqual(["first"]);
    expect(answered).toMatchObject({ answeredBy: role, fellBack: false });
  });

  it.each(NOT_ANSWERED)(
    "isn't asked when the run fails for a reason of the site's own (%s)",
    async (_what, failure) => {
      const asked: string[] = [];
      await expect(
        withFallback(
          role,
          target => {
            asked.push(target.provider);
            return Promise.reject(failure);
          },
          vi.fn()
        )
      ).rejects.toBe(failure);
      expect(asked).toEqual(["first"]);
    }
  );

  it("is never asked when none is set, which is the default", async () => {
    const alone: ResolvedRole = {
      role: "writer",
      provider: "first",
      model: "m1",
      tested: "known",
      setIn: "config",
    };
    const asked: string[] = [];
    await expect(
      withFallback(
        alone,
        target => {
          asked.push(target.provider);
          return Promise.reject(ANSWERED[1][1]);
        },
        vi.fn()
      )
    ).rejects.toBe(ANSWERED[1][1]);
    expect(asked).toEqual(["first"]);
  });
});
