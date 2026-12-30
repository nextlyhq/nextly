/**
 * What a run's failure means to its job.
 *
 * What separates a right answer from a plausible wrong one: a starter's lost
 * right counted as one failed entry after another, a budget's end that burns
 * the entry it met, and an entry's own refusal that stops the whole job.
 */
import { NextlyError, type RunAsCaller } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  budgetUsedUp,
  callerNoLongerStands,
  modelNotPriced,
  providerFailed,
  providerRefused,
} from "../pipeline/errors";

import { endOfFailure } from "./entry";
import { budgetPause, pricePause, tooLongPause } from "./words";

const asked = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("@nextlyhq/plugin-sdk", async original => ({
  ...(await original<object>()),
  aiTaskStatusAs: asked.status,
}));

const caller = { user: { id: "u1" } } as unknown as RunAsCaller;
const job = {
  task: { owner: "@test/words", name: "alt" },
  target: { collection: "posts", field: "summary" },
};
const NOW = new Date("2026-11-12T10:00:00Z");
const end = (error: unknown) => endOfFailure(error, caller, job);
const used = (budget: "site" | "person" | "task", measured = false) =>
  budgetUsedUp("t", {
    measured,
    budget,
    used: "$1.00",
    limit: "$1.00",
    startsAgain: "1 December 2026",
    retryAfterSeconds: 1,
  });

beforeEach(() => {
  asked.status.mockReset().mockResolvedValue({ available: true });
});

describe("a failed run, as its job takes it", () => {
  it.each([
    ["site", "site_budget_used_up", "November 2026's site budget is used up."],
    ["person", "person_budget_used_up", "the person who started this"],
    ["task", "task_budget_used_up", "this task"],
  ] as const)(
    "finds no room in the %s budget, which the job's pause names, and from when it can go on",
    async (budget, code, words) => {
      expect(await end(used(budget))).toEqual({ end: "no-room", budget });
      const { code: said, text } = budgetPause(budget, NOW);
      expect(said).toBe(code);
      expect(text).toContain(words);
      expect(text).toContain("1 December 2026, or after the budget is raised");
      // No amount: a job is shown to people who may not manage budgets.
      expect(text).not.toContain("$");
      expect(text.length).toBeLessThanOrEqual(200);
    }
  );

  it("fails one entry too long for what is left, where one of the usual length still fits", async () => {
    expect(await end(used("site", true))).toEqual({
      end: "failed",
      code: "TOO_LONG_FOR_BUDGET",
      inARow: true,
      budget: "site",
    });
  });

  it("says what an entry costs now and what was agreed to, in full, where the price changed", () => {
    // Both would round to a cent: whoever resumes must see which is more.
    const { text } = pricePause(4_200, 6_100);
    expect(text).toContain("$0.0061 now");
    expect(text).toContain("was at $0.0042");
    expect(pricePause(4_200, null).text).toContain("a cost nobody knows");
    // None was agreed to, so there is no earlier cost to name.
    const first = pricePause(null, 6_100).text;
    expect(first).toContain("had none when this was agreed to");
    expect(first).toContain("$0.0061 now");
    expect(first).not.toContain("was at");
    for (const each of [text, pricePause(4_200, null).text, first]) {
      expect(each.length).toBeLessThanOrEqual(200);
    }
  });

  it.each(["site", "person", "task"] as const)(
    "doesn't call the %s budget used up where entries are too long for what is left of it",
    budget => {
      // The month with the longest name.
      const { code, text } = tooLongPause(budget, new Date("2026-09-12"));
      expect(code).toBe("entries_too_long");
      expect(text).toContain("need more than is left of September 2026's");
      expect(text).not.toContain("used up");
      expect(text).not.toContain("$");
      expect(text.length).toBeLessThanOrEqual(200);
    }
  );

  it("pauses where a model has no price, or the site can't run the task", async () => {
    expect(await end(modelNotPriced("t", "p", "m"))).toMatchObject({
      end: "pause",
      reason: { code: "model_not_priced" },
    });
    expect(await end(NextlyError.serviceUnavailable())).toMatchObject({
      end: "pause",
      reason: { code: "ai_not_available" },
    });
  });

  it("lays a provider's failure at the provider", async () => {
    const call = { provider: "p", role: "fast" as const };
    expect(await end(providerFailed(call, 503, 3))).toEqual({
      end: "failed",
      code: "AI_PROVIDER_FAILED",
      inARow: true,
    });
    expect(await end(providerRefused(call, 401, true))).toMatchObject({
      inARow: true,
    });
  });

  it("stops the job once its starter no longer stands", async () => {
    for (const error of [
      callerNoLongerStands("t"),
      NextlyError.authRequired(),
    ]) {
      // Not in the words a sign-in is refused with, which say nothing here.
      await expect(end(error)).rejects.toMatchObject({
        code: "AI_CALLER_NO_LONGER_STANDS",
        publicMessage: expect.stringContaining(
          "the person who started it"
        ) as unknown,
      });
    }
  });

  it("fails one entry its starter may not have, while they may still run the task there", async () => {
    for (const error of [NextlyError.forbidden(), NextlyError.notFound()]) {
      expect(await end(error)).toEqual({
        end: "failed",
        code: String(error.code),
        inARow: false,
      });
    }
    expect(asked.status).toHaveBeenCalledWith(caller, job.task, {
      collection: "posts",
    });
  });

  it("stops the job once they may not run the task there at all, naming what they lack", async () => {
    asked.status.mockResolvedValue({
      available: false,
      reason: "missing-permission",
      permission: "update-posts",
    });
    for (const error of [NextlyError.forbidden(), NextlyError.notFound()]) {
      await expect(end(error)).rejects.toMatchObject({
        code: "FORBIDDEN",
        publicMessage: expect.stringContaining('"update-posts"') as unknown,
      });
    }
  });

  it("pauses once the task is gone from the site, rather than calling every entry missing", async () => {
    asked.status.mockResolvedValue(undefined);
    expect(await end(NextlyError.notFound())).toMatchObject({
      end: "pause",
      reason: { code: "ai_not_available" },
    });
  });

  it("fails one entry for an answer that can't be used, and for what nobody foresaw", async () => {
    const unusable = NextlyError.externalService({ publicMessage: "x" });
    expect(await end(unusable)).toMatchObject({
      code: "AI_ANSWER_UNUSABLE",
      inARow: false,
    });
    for (const error of [new Error("driver: secret"), NextlyError.internal()]) {
      expect(await end(error)).toEqual({
        end: "failed",
        code: "FAILED_UNEXPECTEDLY",
        inARow: false,
      });
    }
  });
});
