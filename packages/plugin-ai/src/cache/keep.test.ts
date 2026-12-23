/**
 * Keeping an answer never fails the run that has it: an answer that can't be
 * written as JSON at all is left unkept, with a plain reason logged, and the
 * keep resolves as for any answer it skips.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  altTextTask,
  requestFor,
  runtimeOver,
  transport,
} from "../pipeline/__tests__/fixtures";
import { keepInCache } from "../pipeline/steps/cache";
import type { ModelAnswer, PipelineRun } from "../pipeline/types";

import { startCache } from "./started";

/** An answer nested deeper than JSON can be written. */
function tooDeep(): unknown {
  let answer: unknown = "leaf";
  for (let depth = 0; depth < 200_000; depth += 1) answer = [answer];
  return answer;
}

describe("keeping an answer for reuse", () => {
  it("skips an answer that can't be written as JSON, logs why, and never fails the run", async () => {
    const runtime = runtimeOver(
      transport(() => Promise.reject(new Error("no call is made")))
    );
    const touched: string[] = [];
    const db = new Proxy(
      {},
      {
        get: (_target, name) => {
          touched.push(String(name));
          throw new Error("the database is never reached");
        },
      }
    );
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    startCache(runtime, {
      db,
      logger,
      services: { jobs: { queue: vi.fn() } },
    } as unknown as PluginContext);
    const task = altTextTask({ cacheable: true });
    const run: PipelineRun = {
      request: requestFor(task),
      task,
      role: {
        role: "fast",
        provider: "box",
        model: "m1",
        tested: "known",
        setIn: "config",
      },
      startedAt: 0,
      runId: "0190a7f0-0000-7000-8000-000000000004",
    };
    const answer: ModelAnswer = {
      answer: tooDeep(),
      usage: {
        model: "m1",
        tokensIn: 1,
        tokensOut: 1,
        estimatedCostMicroUsd: 0,
      },
      answeredBy: { provider: "box", model: "m1", tested: "known" },
    };

    await expect(
      keepInCache(
        run,
        {
          siteInstructions: [],
          data: { content: { input: run.request.input }, leftOut: [] },
        },
        { answer: answer.answer },
        answer,
        {
          runtime,
          site: {
            readTarget: vi.fn(),
            neverSend: vi.fn(),
            collectionFacts: vi.fn(),
          },
        }
      )
    ).resolves.toBeUndefined();

    expect(touched).toEqual([]);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "An AI answer could not be written as JSON to keep for reuse",
      expect.objectContaining({
        kind: "ai-cache-answer-unserializable",
        task: "@test/media/alt-text",
        error: "RangeError",
      })
    );
  });
});
