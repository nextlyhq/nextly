/**
 * Whose turn it is among the jobs of one task, over a list of runs.
 *
 * What separates a right rule from a plausible wrong one: two jobs that come
 * at once both working, or both waiting for good; a job resumed later losing
 * its place to one started after it; and a job of another task waited for.
 */
import type { RunView } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { BULK_KIND, firstPosition, type JobPosition } from "./job";
import { jobInFront, waitsBehind, type Runs } from "./queue";

const TASK = { owner: "@test/words", name: "alt" };

function job(
  id: string,
  minute: number,
  state: RunView["state"],
  turn: JobPosition["turn"],
  { task = TASK, queued = minute }: { task?: typeof TASK; queued?: number } = {}
): RunView {
  const at = (each: number) => new Date(Date.UTC(2026, 11, 1, 0, each));
  return {
    id,
    kind: BULK_KIND,
    state,
    input: {
      task,
      target: { collection: "posts", field: "summary" },
      entries: ["1"],
      confirm: "c",
      startId: "s",
      startedOn: null,
      entryCost: null,
    },
    position: { ...firstPosition(at(minute)), turn },
    queuedAt: at(queued),
  } as unknown as RunView;
}

/** The runs a list answers as core does: of the states asked, newest queued first, a page at a time. */
function runsOf(all: readonly RunView[]): Runs {
  const sorted = [...all].sort(
    (a, b) =>
      b.queuedAt.getTime() - a.queuedAt.getTime() || (a.id < b.id ? 1 : -1)
  );
  return {
    list: ({ states, limit = 20, after } = {}) => {
      const from =
        after === undefined
          ? 0
          : sorted.findIndex(each => each.id === after.id) + 1;
      return Promise.resolve(
        sorted
          .slice(from)
          .filter(each => states?.includes(each.state) ?? true)
          .slice(0, limit)
      );
    },
  };
}

/** Whether the job `id` of `all` waits. */
function waits(all: readonly RunView[], id: string): Promise<boolean> {
  const own = all.find(each => each.id === id);
  const { startedAt } = own?.position as unknown as JobPosition;
  return waitsBehind(runsOf(all), { id, task: TASK, startedAt });
}

describe("the queue of a task's jobs", () => {
  it("lets a job alone work, and one of another task beside it", async () => {
    const other = job("b", 0, "running", "taken", {
      task: { ...TASK, name: "summary" },
    });
    expect(await waits([job("a", 1, "running", "new"), other], "a")).toBe(
      false
    );
  });

  it.each(["queued", "running", "paused"] as const)(
    "keeps a job waiting behind an earlier one that is %s",
    async state => {
      const all = [job("a", 0, state, "new"), job("b", 1, "running", "new")];
      expect(await waits(all, "b")).toBe(true);
    }
  );

  it.each(["done", "failed", "cancelled"] as const)(
    "lets it go on once the earlier one is %s",
    async state => {
      const all = [job("a", 0, state, "taken"), job("b", 1, "running", "new")];
      expect(await waits(all, "b")).toBe(false);
    }
  );

  it("never lets two that come at once both work, and lets the earlier go once the later waits", async () => {
    const both = [
      job("a", 0, "running", "new"),
      job("b", 0, "running", "new"),
    ];
    expect([await waits(both, "a"), await waits(both, "b")]).toEqual([
      true,
      true,
    ]);
    const next = [
      job("a", 0, "running", "waiting"),
      job("b", 0, "running", "waiting"),
    ];
    expect([await waits(next, "a"), await waits(next, "b")]).toEqual([
      false,
      true,
    ]);
  });

  it("keeps an earlier job that was taken up again waiting while a later one has the turn", async () => {
    const all = [
      job("a", 0, "running", "waiting", { queued: 9 }),
      job("b", 1, "paused", "taken"),
    ];
    expect(await waits(all, "a")).toBe(true);
  });

  it("keeps a resumed job's place, though it was queued again after the next one", async () => {
    const all = [
      job("a", 0, "queued", "taken", { queued: 9 }),
      job("b", 1, "running", "waiting"),
    ];
    expect([await waits(all, "a"), await waits(all, "b")]).toEqual([
      false,
      true,
    ]);
  });

  it("names the job in front: the one with the turn, else the first of those before it", async () => {
    const all = [
      job("a", 0, "paused", "waiting"),
      job("b", 1, "paused", "taken"),
      job("c", 2, "running", "waiting"),
    ];
    const front = (own: string, startedAt: string) =>
      jobInFront(runsOf(all), { id: own, task: TASK, startedAt });
    const { startedAt } = firstPosition(new Date(Date.UTC(2026, 11, 2)));
    expect((await front("c", startedAt))?.run.id).toBe("b");
    expect((await front("b", startedAt))?.run.id).toBe("a");
  });

  it("finds the job in front beyond the first page of runs", async () => {
    const later = Array.from({ length: 150 }, (_, at) =>
      job(`later-${String(at).padStart(3, "0")}`, 5, "queued", "new")
    );
    const all = [...later, job("a", 0, "paused", "taken")];
    expect(await waits(all, "later-000")).toBe(true);
  });
});
