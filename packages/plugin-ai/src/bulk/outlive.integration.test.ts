/**
 * AI jobs that outlive what was so when they started: a list too short for
 * them all, a deployment that changes their task, a server whose clock is
 * behind the one that began them, and requests that come late or twice.
 *
 * What separates a right job from a plausible wrong one: a queue whose first
 * job nobody is shown, so that nothing in it moves again; an entry sent to a
 * model whose answer would be saved as a draft, or thrown away; an entry paid
 * for twice, since its run sorts before one made earlier, its server stopped
 * before that run was in the ledger, or its job's confirm came again; and a price gone on at that nobody agreed to.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KEEP_MONTHS } from "../ledger/rollup";
import { usageTable } from "../ledger/tables";
import { suggestions } from "../schema/tables";

import { bulkSite, SLOW, type Doc } from "./__tests__/site";
import { OWNER } from "./__tests__/tasks";
import { estimatedAt } from "./estimate";

/** How far the clock that names runs is from this machine's, in milliseconds. */
const clock = vi.hoisted(() => ({ behind: 0 }));
vi.mock(import("../ledger/run-id"), async original => {
  const { newRunId } = await original();
  return {
    newRunId: (now: number = Date.now()) => newRunId(now - clock.behind),
  };
});

/** Whether a run's row can't be written to the ledger, as where its server stops first. */
const ledger = vi.hoisted(() => ({ away: false }));
vi.mock(import("../ledger/record"), async original => {
  const record = await original();
  return {
    ...record,
    writeLedgerRow: (...row) =>
      ledger.away
        ? Promise.reject(new Error("the server stopped"))
        : record.writeLedgerRow(...row),
  };
});

/** Called as a request is about to ask whether a budget has room. */
const room = vi.hoisted(() => ({
  asking: (): Promise<void> => Promise.resolve(),
}));
vi.mock(import("./budgets"), async original => {
  const budgets = await original();
  return {
    ...budgets,
    assertRoom: async (...asked) => {
      await room.asking();
      return budgets.assertRoom(...asked);
    },
  };
});

/** What each answer costs: 200 dollars and half a cent. */
const COST = 200_005_000;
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
      estimate,
      price,
      keyOf,
      start,
      job,
      steer,
      driveOn,
      posts,
      waiting,
    } = bulkSite(dialect);

    beforeEach(() => {
      clock.behind = 0;
      ledger.away = false;
      room.asking = () => Promise.resolve();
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

    it.each([
      ["names its job", false],
      ["was kept before suggestions named their jobs", true],
    ])(
      "ask no model again for an entry whose suggestion %s, its server stopped right after it",
      async (_what, older) => {
        const { site, runner } = started();
        const entries = await posts(2);
        const id = await start(runner.as, entries);
        let lost = false;
        on.stepping = async position => {
          if (lost || !atSecond(position)) return;
          lost = true;
          // The older one is told by its run, so that is in the ledger.
          ledger.away = !older;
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
          ledger.away = false;
          if (!older) return;
          const { db } = plugin();
          await db
            .update(suggestions, { jobId: null })
            .where(eq(db.table(suggestions).entryId, entries[1] ?? ""));
        };
        await driveOn(id);
        expect(lost).toBe(true);
        expect(asked()).toBe(2);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 2,
          waitingForReview: 2,
          // What a call cost whose run never reached the ledger, nobody knows.
          costMicroUsd: (older ? 2 : 1) * COST,
        });
        const runs = await plugin().db.select(usageTable).all();
        expect(runs).toHaveLength(older ? 2 : 1);
      },
      SLOW
    );

    it(
      "count a saved answer by the run that had it, though its server's clock is behind",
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

    it(
      "answer a confirm that comes again once they are done, and start anew for an estimate made since",
      async () => {
        const { runner } = started();
        const entries = await posts(1);
        const confirmed = async () => ({
          ...ask(entries),
          confirm: (await estimate(runner.as, entries)).body["confirm"],
        });
        const press = (body: unknown) => call("POST", "jobs", runner.as, body);
        const idOf = ({ body }: { body: Doc }) => (body["item"] as Doc)["id"];
        const [one, other] = [await confirmed(), await confirmed()];
        const first = await press(one);
        expect(first.status).toBe(201);
        const id = String(idOf(first));
        expect(idOf(await press(other))).toBe(id);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done" });
        for (const again of [one, other]) {
          const answered = await press(again);
          expect(answered.status).toBe(200);
          expect(idOf(answered)).toBe(id);
        }
        // Of the second it ended in, an estimate is still taken for its own.
        await new Promise(done => setTimeout(done, 1_100));
        const anew = await press(await confirmed());
        expect(anew.status).toBe(201);
        expect(idOf(anew)).not.toBe(id);
        expect(asked()).toBe(1);
      },
      SLOW
    );

    it(
      "answer a start that looked before they were begun, and was recorded once they were done",
      async () => {
        const { runner } = started();
        const entries = await posts(1);
        const confirmed = async () => ({
          ...ask(entries),
          confirm: (await estimate(runner.as, entries)).body["confirm"],
        });
        const [one, other] = [await confirmed(), await confirmed()];
        const press = (body: unknown) => call("POST", "jobs", runner.as, body);
        const idOf = ({ body }: { body: Doc }) =>
          String((body["item"] as Doc)["id"]);
        let first = "";
        on.recording = async () => {
          on.recording = () => Promise.resolve();
          first = idOf(await press(one));
          await driveOn(first);
        };
        const late = await press(other);
        expect(await job(first)).toMatchObject({ state: "done" });
        expect(late.status).toBe(200);
        expect(idOf(late)).toBe(first);
        const left = await plugin().services.runs.list({
          states: ["queued", "running", "paused"],
        });
        expect(left).toEqual([]);
        expect(asked()).toBe(1);
      },
      SLOW
    );

    it(
      "say what they cost once the ledger's rows of them are rolled up, and don't go on without those",
      async () => {
        const { site, runner } = started();
        await price();
        const id = await start(runner.as, await posts(1));
        await driveOn(id);
        const cost = (await job(id))["costMicroUsd"];
        expect(cost).toBe(COST);
        const { db } = plugin();
        await db.delete(usageTable).where(eq(db.table(usageTable).jobId, id));
        expect(await job(id)).toMatchObject({ costMicroUsd: cost });

        const [young, old] = [
          await start(runner.as, await posts(1)),
          await start(runner.as, await posts(1)),
        ];
        const long = new Date();
        long.setUTCMonth(long.getUTCMonth() - KEEP_MONTHS - 1);
        for (const [each, startedAt] of [
          [young, new Date()],
          [old, long],
        ] as const) {
          const run = await plugin().services.runs.get(each);
          const position = {
            ...(run?.position as object),
            startedAt: startedAt.toISOString(),
          };
          await site.adapter.update(
            "nextly_data_runs",
            {
              state: "paused",
              stage: "budget: Used up.",
              position: JSON.stringify(position),
            },
            { and: [{ column: "id", op: "=", value: each }] }
          );
        }
        const refused = await steer(old, "resume", runner.as);
        expect(refused.status).toBe(409);
        expect(JSON.stringify(refused.body)).toContain("13 months ago");
        expect(await job(old)).toMatchObject({ state: "paused" });
        // The control: a young one goes on.
        expect((await steer(young, "resume", runner.as)).status).toBe(200);
        // Resumed past the package's route, as `nextly jobs resume` does, it
        // pauses again before its next entry.
        const before = asked();
        await plugin().services.runs.resume(old);
        await driveOn(old);
        expect(await job(old)).toMatchObject({
          state: "paused",
          pause: { code: "job_too_old" },
          left: 1,
        });
        expect(asked()).toBe(before);
      },
      SLOW
    );

    it.each([
      ["done in the very second of the estimate", "done", 0, 200],
      ["stopped before its end since", "failed", 1, 200],
      ["done in the second before", "done", -1, 201],
    ] as const)(
      "answer the confirm of an estimate made while they went on: %s",
      async (_what, state, seconds, status) => {
        const { site, runner } = started();
        const entries = await posts(1);
        const confirmed = async () => ({
          ...ask(entries),
          confirm: String((await estimate(runner.as, entries)).body["confirm"]),
        });
        const [one, other] = [await confirmed(), await confirmed()];
        const press = (body: unknown) => call("POST", "jobs", runner.as, body);
        const first = ((await press(one)).body["item"] as Doc)["id"];
        await driveOn(String(first));
        // The end as every database can keep it: in whole seconds.
        const second = Math.floor(estimatedAt(other.confirm).getTime() / 1_000);
        await site.adapter.update(
          "nextly_data_runs",
          { state, ended_at: new Date((second + seconds) * 1_000) },
          { and: [{ column: "id", op: "=", value: String(first) }] }
        );
        const late = await press(other);
        expect(late.status).toBe(status);
        const same = (late.body["item"] as Doc)["id"] === first;
        expect(same).toBe(status === 200);
      },
      SLOW
    );

    it(
      "are a person's own and their key's own, though both send one confirm",
      async () => {
        const { runner } = started();
        const key = await keyOf(runner, "sends the same confirm");
        const entries = await posts(1);
        const { body } = await estimate(runner.as, entries);
        const sent = { ...ask(entries), confirm: body["confirm"] };
        const ids = new Set<unknown>();
        for (const as of [runner.as, key]) {
          const begun = await call("POST", "jobs", as, sent);
          expect(begun.status).toBe(201);
          const item = begun.body["item"] as Doc;
          expect(item).toMatchObject({ maySteer: true });
          const again = await call("POST", "jobs", as, sent);
          expect(again.status).toBe(200);
          expect((again.body["item"] as Doc)["id"]).toBe(item["id"]);
          ids.add(item["id"]);
        }
        expect(ids.size).toBe(2);
      },
      SLOW
    );

    it(
      "aren't resumed by a request that agreed to a price asked about before the one they ask about now",
      async () => {
        const { runner } = started();
        const id = await start(runner.as, await posts(3));
        on.stepping = async position => {
          if (atSecond(position)) await price(2);
        };
        await driveOn(id);
        const asks = async () =>
          ((await job(id))["newPrice"] as Doc)["entryMicroUsd"];
        const agreed = { entryMicroUsd: Number(await asks()) };
        on.stepping = () => Promise.resolve();
        // While the first request asks about the budgets, a second resumes the
        // job, which goes on until the price has risen once more.
        room.asking = async () => {
          room.asking = () => Promise.resolve();
          const second = await steer(id, "resume", runner.as, agreed);
          expect(second.status).toBe(200);
          await price(3);
          await driveOn(id);
        };
        const late = await steer(id, "resume", runner.as, agreed);
        expect(late.status).toBe(409);
        expect(await job(id)).toMatchObject({ state: "paused", done: 1 });
        expect(await asks()).toBe((3 * agreed.entryMicroUsd) / 2);
        expect(asked()).toBe(1);
      },
      SLOW
    );
  }
);
