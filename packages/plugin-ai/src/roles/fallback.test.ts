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

function failing(reason: string): NextlyError {
  return NextlyError.serviceUnavailable({ logContext: { reason } });
}

describe("a fallback", () => {
  it.each(["ai-provider-failed", "ai-provider-unreachable"])(
    "answers when the first provider fails with %s, naming the model that answered",
    async reason => {
      const onFallback = vi.fn();
      const asked: string[] = [];
      const answered = await withFallback(
        role,
        target => {
          asked.push(target.provider);
          return target.provider === "first"
            ? Promise.reject(failing(reason))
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

  it.each(["ai-provider-key-missing", "ai-provider-key-unreadable", "other"])(
    "isn't asked when the run fails for a reason of the site's own (%s)",
    async reason => {
      const asked: string[] = [];
      await expect(
        withFallback(
          role,
          target => {
            asked.push(target.provider);
            return Promise.reject(failing(reason));
          },
          vi.fn()
        )
      ).rejects.toMatchObject({ logContext: { reason } });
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
          return Promise.reject(failing("ai-provider-failed"));
        },
        vi.fn()
      )
    ).rejects.toMatchObject({ logContext: { reason: "ai-provider-failed" } });
    expect(asked).toEqual(["first"]);
  });
});
