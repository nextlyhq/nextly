/**
 * AI jobs that outlive what was so when they started: a list too short for
 * them all, a deployment that changes their task, and a server whose clock is
 * behind the one that began them.
 *
 * What separates a right job from a plausible wrong one: a queue whose first
 * job nobody is shown, so that nothing in it moves again; an entry sent to a
 * model whose answer would be saved as a draft, or thrown away; and an entry
 * paid for twice since its run sorts before one made earlier.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bulkSite, SLOW, type Doc } from "./__tests__/site";
import { OWNER } from "./__tests__/tasks";

/** How far the clock that names runs is from this machine's, in milliseconds. */
const clock = vi.hoisted(() => ({ behind: 0 }));
vi.mock(import("../ledger/run-id"), async original => {
  const { newRunId } = await original();
  return {
    newRunId: (now: number = Date.now()) => newRunId(now - clock.behind),
  };
});

const TEN_MINUTES = 10 * 60_000;
/** The most jobs a list answers. */
const LISTED = 20;

/** Whether the job's first entry is behind it, and its second not yet. */
const atSecond = (position: unknown): boolean =>
  (position as { next: number }).next === 1;

describe.each(getConfiguredTestDialects())(
  "AI jobs that outlive their start on %s",
  (dialect: TestDialect) => {
    const {
      on,
      started,
      plugin,
      asked,
      call,
      ask,
      start,
      job,
      steer,
      driveOn,
      posts,
      waiting,
    } = bulkSite(dialect);

    beforeEach(() => {
      clock.behind = 0;
    });

    it(
      "are listed with the one the others wait for, however many there are",
      async () => {
        const { runner } = started();
        const ids: string[] = [];
        for (const entry of await posts(LISTED + 1)) {
          ids.push(await start(runner.as, [entry]));
        }
        const [first = "", second = ""] = ids;
        const list = async (query: string) => {
          const { status, body } = await call("GET", `jobs${query}`, runner.as);
          expect(status).toBe(200);
          return body["items"] as Doc[];
        };
        const named = `?owner=${encodeURIComponent(OWNER)}&name=alt`;
        for (const query of [named, ""]) {
          const jobs = await list(query);
          expect(jobs).toHaveLength(LISTED);
          // Newest first, so the one that all of them wait for comes last.
          expect(jobs.at(-1)).toMatchObject({ id: first, waitsForTurn: false });
        }
        expect((await steer(first, "cancel", runner.as)).status).toBe(200);
        const after = await list(named);
        expect(after.at(-1)).toMatchObject({ id: second, waitsForTurn: false });
        // One that is over is left out while others aren't, and comes back
        // once there is room.
        expect(after.map(each => each["id"])).not.toContain(first);
        expect((await steer(second, "cancel", runner.as)).status).toBe(200);
        const states = (await list(named)).map(each => each["state"]);
        expect(states.filter(state => state === "queued")).toHaveLength(19);
        expect(states.filter(state => state === "cancelled")).toHaveLength(1);
      },
      SLOW
    );

    it.each([
      ["keeps its result as a draft", "fill"],
      ["may not run over many entries", "one"],
    ])(
      "pause before the next entry once their task %s, and go on where it may again",
      async (_what, changed) => {
        const { runner } = started();
        const id = await start(runner.as, await posts(2));
        // The task as a deployment left it, from the second entry on.
        on.given = (input, position) =>
          atSecond(position)
            ? { ...input, task: { owner: OWNER, name: changed } }
            : input;
        await driveOn(id);
        expect(asked()).toBe(1);
        const paused = await job(id);
        expect(paused).toMatchObject({
          state: "paused",
          pause: { code: "task_changed" },
          done: 1,
          left: 1,
        });
        expect((paused["pause"] as Doc)["text"]).toContain(
          "can't run over many entries any more"
        );
        on.given = input => input;
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 2 });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "ask no model again for an entry whose lost step ran on a server with an earlier clock",
      async () => {
        const { site, runner } = started();
        const entries = await posts(2);
        const id = await start(runner.as, entries);
        let lost = false;
        on.stepping = async position => {
          if (lost || !atSecond(position)) return;
          lost = true;
          clock.behind = TEN_MINUTES;
          // The step as far as it got: the entry's run, and nothing saved.
          await site.nextly.ai.run({
            user: { id: runner.id },
            task: ask([]).task,
            input: {},
            target: {
              collection: "posts",
              id: entries[1] ?? "",
              field: "summary",
            },
            startedBy: "bulk",
            jobId: id,
          });
        };
        await driveOn(id);
        expect(lost).toBe(true);
        // The control: the lost run's id sorts before the first entry's.
        const kept = new Map(
          (await waiting()).map(row => [row.entryId, row.runId ?? ""])
        );
        const [one = "", two = ""] = entries.map(each => kept.get(each) ?? "");
        expect([one, two].sort()).toEqual([two, one]);
        expect(asked()).toBe(2);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 2,
          waitingForReview: 2,
        });
      },
      SLOW
    );

    it(
      "tell a saved answer and a cost nobody knows by the run that had them, though its server's clock is behind",
      async () => {
        const { runner } = started();
        const [paid = "", saved = ""] = await posts(2);
        await driveOn(await start(runner.as, [saved], "kept"));
        expect(asked()).toBe(1);
        const id = await start(runner.as, [paid, saved], "kept");
        on.stepping = position => {
          if (atSecond(position)) clock.behind = TEN_MINUTES;
          return Promise.resolve();
        };
        await driveOn(id);
        expect(asked()).toBe(2);
        expect(await job(id)).toMatchObject({ done: 2, saved: 1 });
        const run = await plugin().services.runs.get(id);
        expect(run?.result).toMatchObject({ done: 2, saved: 1 });
      },
      SLOW
    );
  }
);
