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
const end = (error: unknown) => endOfFailure(error, caller, job, NOW);
const used = (budget: "site" | "person" | "task") =>
  budgetUsedUp("t", {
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
    "pauses on the %s budget, saying which and from when",
    async (budget, code, words) => {
      const got = await end(used(budget));
      expect(got).toMatchObject({ end: "pause", reason: { code } });
      const text = got.end === "pause" ? got.reason.text : "";
      expect(text).toContain(words);
      expect(text).toContain("1 December 2026, or after the budget is raised");
      // No amount: a job is shown to people who may not manage budgets.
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
      byProvider: true,
    });
    expect(await end(providerRefused(call, 401, true))).toMatchObject({
      byProvider: true,
    });
  });

  it("stops the job once its starter no longer stands", async () => {
    for (const error of [
      callerNoLongerStands("t"),
      NextlyError.authRequired(),
    ]) {
      await expect(end(error)).rejects.toBe(error);
    }
  });

  it("fails one entry its starter may not have, while they may still run the task there", async () => {
    for (const error of [NextlyError.forbidden(), NextlyError.notFound()]) {
      expect(await end(error)).toEqual({
        end: "failed",
        code: String(error.code),
        byProvider: false,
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
      byProvider: false,
    });
    for (const error of [new Error("driver: secret"), NextlyError.internal()]) {
      expect(await end(error)).toEqual({
        end: "failed",
        code: "FAILED_UNEXPECTEDLY",
        byProvider: false,
      });
    }
  });
});
