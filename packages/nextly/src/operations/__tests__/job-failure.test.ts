/**
 * What a failed background run's job says of its failure, by door: the run's stored failure is the
 * thrown message of a step, which can carry a driver's words, table names or rejected values. The
 * person's own machine is told it without the values; every other door is told a fixed message.
 *
 * What separates a correct mapping from a plausible broken one: the stored message handed to every
 * door alike (the site and chat doors would show it), or withheld from the local door too (the
 * control: a person on their own machine loses what failed).
 */
import { describe, expect, it } from "vitest";

import type { Door } from "../definition";
import { jobOf } from "../long/job";

import { queuedStubRun } from "./long-run-fixtures";

const STORED =
  'duplicate key value violates unique constraint "nextly_posts_pkey": Key (id)=(p-41) already exists';

const failedRun = () => ({
  ...queuedStubRun(),
  state: "failed" as const,
  error: STORED,
});

describe("a failed background run's job", () => {
  it.each<Door>(["site", "chat"])(
    "is told only a fixed message through the %s door",
    async door => {
      const job = await jobOf(failedRun(), undefined, door);
      expect(job.failure).toEqual({
        code: expect.any(String),
        message: "The background run failed.",
      });
      expect(JSON.stringify(job)).not.toContain("nextly_posts_pkey");
    }
  );

  it("is told its stored failure, without the values, on the person's own machine (control)", async () => {
    const job = await jobOf(failedRun(), undefined, "local");
    expect(job.failure?.message).toBe(
      'duplicate key value violates unique constraint "nextly_posts_pkey": Key (id)=([values left out]) already exists'
    );
  });
});
