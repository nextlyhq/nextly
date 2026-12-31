/**
 * What a background run's job says of its failure and of what it made, by door.
 *
 * Its failure: the run's stored failure is the
 * thrown message of a step, which can carry a driver's words, table names or rejected values. The
 * person's own machine is told it; every other door is told a fixed message.
 *
 * What separates a correct mapping from a plausible broken one: the stored message handed to every
 * door alike (the site and chat doors would show it), or withheld from the local door too (the
 * control: a person on their own machine loses what failed).
 *
 * What it made, for a run no long operation started: its result and the names of what it counts are
 * told on the person's own machine, and elsewhere only to whoever its kind lets read them. A
 * plausible broken mapping hides one and forgets the other, or hides how far the run got as well.
 */
import { describe, expect, it } from "vitest";

import type { Door } from "../definition";
import { assembleOperationList } from "../list";
import { jobOf } from "../long/job";

import { queuedStubRun, stubExportOperation } from "./long-run-fixtures";

const STORED =
  'duplicate key value violates unique constraint "nextly_posts_pkey": Key (id)=(p-41) already exists';

const failedRun = () => ({
  ...queuedStubRun(),
  state: "failed" as const,
  error: STORED,
});

describe("what a background run made", () => {
  const doneRun = () => ({
    ...queuedStubRun(),
    state: "done" as const,
    counts: { "unread-letters": { done: 3, total: 3 } },
    result: { exported: 3 },
  });

  it.each<Door>(["site", "chat"])(
    "is left out through the %s door, where nothing says the person may read it",
    async door => {
      const job = await jobOf(doneRun(), undefined, door);
      expect(job).not.toHaveProperty("result");
      expect(job.counts).toEqual([]);
      expect(JSON.stringify(job)).not.toContain("unread-letters");
      // How far it got is told all the same.
      expect(job).toMatchObject({
        state: "done",
        progress: { done: 3, total: 3 },
      });

      const read = await jobOf(doneRun(), undefined, door, true);
      expect(read.result).toEqual({ exported: 3 });
      expect(read.counts.map(count => count.name)).toEqual(["unread-letters"]);
    }
  );

  it("is told on the person's own machine, and through any door for a long operation's run (controls)", async () => {
    const local = await jobOf(doneRun(), undefined, "local");
    expect(local.result).toEqual({ exported: 3 });
    const list = await assembleOperationList({ core: [stubExportOperation] });
    const long = list.byId(stubExportOperation.id);
    expect(long).toBeDefined();
    const operations = await jobOf(doneRun(), long, "site");
    expect(operations.result).toEqual({ exported: 3 });
    expect(operations.counts).toHaveLength(1);
  });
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

  it("is told its stored failure on the person's own machine (control)", async () => {
    const job = await jobOf(failedRun(), undefined, "local");
    expect(job.failure?.message).toBe(STORED);
  });
});
