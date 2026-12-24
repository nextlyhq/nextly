/**
 * The usage ledger on a started site, on each dialect: one row per admitted
 * run, however it ended, none for a refused one, and no content in any of
 * them; a waiting run's result settled later; rows older than the months
 * kept rolled into monthly totals, once; and the usage route's totals and
 * CSV, for those who manage the AI settings only.
 */
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import type { AIUsageEvent } from "nextly/ai-contract";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { settings } from "../schema/tables";

import {
  ANSWER,
  OWNER,
  PHRASE,
  PRICE,
  ROW_COST,
  startLedgerSite,
  type LedgerTestSite,
} from "./__tests__/site";
import { updateRunResult } from "./record";
import { groupKeyOf, rollUpOldUsage } from "./rollup";
import { usageMonthlyTable, usageTable } from "./tables";
import { wholeNumber } from "./totals";

const SLOW = 180_000;

describe.each(getConfiguredTestDialects())(
  "the AI usage ledger on %s",
  (dialect: TestDialect) => {
    let t: LedgerTestSite;

    beforeAll(async () => {
      t = await startLedgerSite(dialect);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    beforeEach(async () => {
      await t.clear();
    });

    it(
      "records one row per run: kept when answered, cached from the cache, failed, and none when refused",
      async () => {
        expect((await t.run("describe")).code).toBeNull();
        expect((await t.run("remembered")).code).toBeNull();
        expect((await t.run("unusable")).code).not.toBeNull();
        // Refused before it was admitted, by a budget of nothing.
        const zero = { site: 0, perPerson: null, tasks: [] };
        expect((await t.route("PUT", "budgets", t.ownerKey, zero)).status).toBe(
          200
        );
        expect((await t.run("describe")).code).toBe("AI_BUDGET_USED_UP");
        expect(
          (
            await t.route("PUT", "budgets", t.ownerKey, {
              ...zero,
              site: null,
            })
          ).status
        ).toBe(200);
        expect(
          (await t.run("describe", { agent: { id: "agent-7" } })).code
        ).toBeNull();
        // Claims core keeps for a person signed in: the admin's, and a bulk
        // job's with its id.
        expect(
          (await t.run("describe", { startedBy: "admin" })).code
        ).toBeNull();
        expect(
          (await t.run("describe", { startedBy: "bulk", jobId: "job-7" })).code
        ).toBeNull();

        // Compared as sets of tuples: runs recorded within one millisecond
        // have ids in no settled order.
        const sorted = (tuples: unknown[][]) =>
          tuples
            .map(tuple => JSON.stringify(tuple))
            .sort()
            .map(text => JSON.parse(text) as unknown);
        const rows = await t.rows();
        expect(
          sorted(
            rows.map(row => [
              row.taskName,
              row.result,
              wholeNumber(row.tokensIn),
              wholeNumber(row.tokensOut),
              row.costMicroUsd === null ? null : wholeNumber(row.costMicroUsd),
              row.startedBy,
              row.agentId,
              row.jobId,
            ])
          )
        ).toEqual(
          sorted([
            ["describe", "kept", 5, 3, ROW_COST, "api", null, null],
            // The cache answered: no tokens, so no cost.
            ["remembered", "cached", 0, 0, 0, "api", null, null],
            // The model answered off the task's shape: it still cost.
            ["unusable", "failed", 5, 3, ROW_COST, "api", null, null],
            ["describe", "kept", 5, 3, ROW_COST, "agent", "agent-7", null],
            ["describe", "kept", 5, 3, ROW_COST, "admin", null, null],
            ["describe", "kept", 5, 3, ROW_COST, "bulk", null, "job-7"],
          ])
        );
        for (const row of rows) {
          expect(row).toMatchObject({
            month: new Date().toISOString().slice(0, 7),
            taskOwner: OWNER,
            taskVersion: 1,
            provider: "stub",
            model: "small",
            role: "fast",
            personId: t.ownerId,
          });
        }
      },
      SLOW
    );

    it(
      "asks the model the run was checked against, though the role is saved again before the call",
      async () => {
        const runtime = t.runtime();
        const real = runtime.role.bind(runtime);
        let asked = 0;
        // From the second look on, the role names another model, as a save
        // between the run's budget check and its call would leave it.
        const role = vi
          .spyOn(runtime, "role")
          .mockImplementation(async name => {
            asked += 1;
            const resolved = await real(name);
            return asked === 1 ? resolved : { ...resolved, model: "unchecked" };
          });
        const sentBefore = t.models.requests.length;
        try {
          expect((await t.run("describe")).code).toBeNull();
        } finally {
          role.mockRestore();
        }
        expect(
          t.models.requests.slice(sentBefore).map(each => each.body.model)
        ).toEqual(["small"]);
        expect((await t.rows()).map(row => row.model)).toEqual(["small"]);
      },
      SLOW
    );

    it(
      "gives core's usage event the cost the run's row was given",
      async () => {
        const events: AIUsageEvent[] = [];
        const stop = t.site.nextly.ai.onUsage(event => {
          events.push(event);
        });
        try {
          expect((await t.run("describe")).code).toBeNull();
        } finally {
          stop();
        }
        const [row] = await t.rows();
        expect(wholeNumber(row?.costMicroUsd)).toBe(ROW_COST);
        expect(events.map(event => event.estimatedCostMicroUsd)).toEqual([
          ROW_COST,
        ]);
      },
      SLOW
    );

    it(
      "tries a row's write once more after a lost lock race, and keeps a paid run whose row still can't be written, logged by its id",
      async () => {
        const db = t.ledger().db;
        const errors = vi.spyOn(t.ledger().logger, "error");
        const real = db.transaction.bind(db);
        /**
         * Transactions run as they do, except that the insert of a ledger
         * row fails with `failure` while `fails` says so: the write itself
         * fails, whatever other transactions the run opens around it.
         */
        const failRowWrites = (failure: Error, fails: () => boolean) =>
          vi.spyOn(db, "transaction").mockImplementation((work, options) =>
            real(
              tx =>
                work(
                  new Proxy(tx, {
                    get: (target, key) =>
                      key === "insert"
                        ? (...args: Parameters<typeof target.insert>) =>
                            args[0] === usageTable && fails()
                              ? Promise.reject(failure)
                              : target.insert(...args)
                        : Reflect.get(target, key),
                  })
                ),
              options
            )
          );
        try {
          // A lock race the database ended once: tried again, and written.
          let raced = 0;
          const once = failRowWrites(
            Object.assign(new Error("deadlock detected"), { code: "40P01" }),
            () => (raced += 1) === 1
          );
          expect((await t.run("describe")).code).toBeNull();
          once.mockRestore();
          expect(raced).toBe(2);
          expect(await t.rows()).toHaveLength(1);
          expect(errors).not.toHaveBeenCalled();

          // A failure no second try mends: the run, paid and done, still
          // answers; its row is missing, and the log names it by its id.
          const failing = failRowWrites(
            new Error(`disk full near ${PHRASE}`),
            () => true
          );
          const ran = await t.run("describe");
          failing.mockRestore();
          expect(ran.code).toBeNull();
          expect(ran.output).toEqual({ alt: ANSWER });
          expect(await t.rows()).toHaveLength(1);
          expect(errors).toHaveBeenCalledTimes(1);
          expect(errors).toHaveBeenCalledWith(
            "An AI run's usage row could not be written",
            expect.objectContaining({
              kind: "ai-usage-row-not-written",
              runId: expect.stringMatching(
                /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
              ),
              task: `${OWNER}/describe`,
            })
          );
          // The error's name, never its message, which may quote content.
          expect(JSON.stringify(errors.mock.calls)).not.toContain(PHRASE);
        } finally {
          errors.mockRestore();
        }
      },
      SLOW
    );

    it(
      "records a run with no cost when the saved prices can't be read, rather than failing it",
      async () => {
        const db = t.ledger().db;
        try {
          await db
            .update(settings, { value: { not: "prices" } })
            .where(eq(db.table(settings).key, "price-overrides"));
          const ran = await t.run("describe");
          expect(ran.code).toBeNull();
          const [row] = await t.rows();
          expect(row?.costMicroUsd).toBeNull();
          expect(row?.result).toBe("kept");
        } finally {
          await t.route("PUT", "prices", t.ownerKey, PRICE);
        }
      },
      SLOW
    );

    it(
      "keeps no prompt, content or answer in the ledger or its totals",
      async () => {
        const sentBefore = t.models.requests.length;
        const ran = await t.run("describe");
        // The control: the phrase was in the content and the input sent, and
        // in the answer handed back, so a scan that misses it reads truly.
        expect(JSON.stringify(t.models.requests.slice(sentBefore))).toContain(
          PHRASE
        );
        expect(JSON.stringify(ran.output)).toContain(PHRASE);
        const rowsBefore = await t.rows();
        expect(rowsBefore).toHaveLength(1);
        // Rolled into a monthly total, as it is once 13 full months have
        // passed, so the totals hold the run too.
        const later = new Date(Date.now() + 450 * 86_400_000);
        await rollUpOldUsage(
          t.ledger().db,
          later,
          new Date(Date.now() + 60_000)
        );
        const rows = await t.rows();
        const totals = await t.ledger().db.select(usageMonthlyTable).all();
        expect(rows).toHaveLength(0);
        expect(totals.map(total => wholeNumber(total.runs))).toEqual([1]);
        expect(JSON.stringify(rowsBefore)).not.toContain(PHRASE);
        expect(JSON.stringify({ rows, totals })).not.toContain(PHRASE);
      },
      SLOW
    );

    it(
      "settles a waiting run's result once, to kept or discarded, by its row's id",
      async () => {
        const waiting = await t.seed({ costMicroUsd: 500, result: "waiting" });
        const kept = await t.seed({ costMicroUsd: 500, result: "kept" });
        const db = t.ledger().db;
        const resultOf = async (id: string) =>
          (
            await db
              .select(usageTable)
              .where(eq(db.table(usageTable).id, id))
              .first()
          )?.result;

        expect(await updateRunResult(db, waiting, "discarded")).toBe(true);
        expect(await resultOf(waiting)).toBe("discarded");
        // Decided once: a second decision, or one for a run that never
        // waited, changes nothing.
        expect(await updateRunResult(db, waiting, "kept")).toBe(false);
        expect(await resultOf(waiting)).toBe("discarded");
        expect(await updateRunResult(db, kept, "discarded")).toBe(false);
        expect(await resultOf(kept)).toBe("kept");
      },
      SLOW
    );

    it(
      "rolls rows older than 13 full months into monthly totals in batches, once, and keeps the rest",
      async () => {
        const db = t.ledger().db;
        const now = new Date("2026-12-17T12:00:00.000Z");
        const old = (day: string) => ({
          month: "2025-10",
          at: new Date(`2025-10-${day}T09:00:00.000Z`),
        });
        // Person and task A: three runs, one unpriced, counted as nothing.
        await t.seed({ ...old("01"), costMicroUsd: 100, tokensIn: 10 });
        await t.seed({ ...old("02"), costMicroUsd: null, tokensIn: 20 });
        await t.seed({ ...old("03"), costMicroUsd: 50, tokensIn: 30 });
        // Trusted server code's run of another task.
        await t.seed({
          ...old("04"),
          personId: null,
          taskName: "unusable",
          costMicroUsd: 7,
        });
        // November 2025 is the oldest month kept on 17 December 2026.
        const keptId = await t.seed({
          month: "2025-11",
          at: new Date("2025-11-01T00:00:00.000Z"),
          costMicroUsd: 9,
        });
        // A total of A's for October already there, which the roll-up adds to,
        // found by its group's key.
        const groupOfA = {
          month: "2025-10",
          personId: t.ownerId,
          taskOwner: OWNER,
          taskName: "describe",
          provider: "stub",
          model: "small",
        };
        await db.insert(usageMonthlyTable, {
          ...groupOfA,
          runs: 2,
          tokensIn: 1_000,
          tokensOut: 6,
          costMicroUsd: 1_000,
          groupKey: groupKeyOf(groupOfA),
        });

        const totals = async () =>
          (await db.select(usageMonthlyTable).all())
            .map(total => ({
              month: total.month,
              personId: total.personId,
              taskName: total.taskName,
              runs: wholeNumber(total.runs),
              tokensIn: wholeNumber(total.tokensIn),
              tokensOut: wholeNumber(total.tokensOut),
              costMicroUsd: wholeNumber(total.costMicroUsd),
            }))
            .sort((a, b) => (a.taskName < b.taskName ? -1 : 1));

        // A pass with no time left rolls nothing and says there is more.
        expect(await rollUpOldUsage(db, now, new Date(0))).toBe("more");
        expect(await t.rows()).toHaveLength(5);

        // Batches of two, so A's rows are rolled across two batches.
        const deadline = new Date(Date.now() + 60_000);
        expect(await rollUpOldUsage(db, now, deadline, 2)).toBe("done");
        const rolled = await totals();
        expect(rolled).toEqual([
          {
            month: "2025-10",
            personId: t.ownerId,
            taskName: "describe",
            runs: 5,
            tokensIn: 1_060,
            tokensOut: 15,
            costMicroUsd: 1_150,
          },
          {
            month: "2025-10",
            personId: null,
            taskName: "unusable",
            runs: 1,
            tokensIn: 5,
            tokensOut: 3,
            costMicroUsd: 7,
          },
        ]);
        expect((await t.rows()).map(row => row.id)).toEqual([keptId]);

        // Run again: nothing is left to roll, and no total changes.
        expect(await rollUpOldUsage(db, now, deadline, 2)).toBe("done");
        expect(await totals()).toEqual(rolled);
        expect((await t.rows()).map(row => row.id)).toEqual([keptId]);

        // The month reads the same from its totals on the usage route.
        const answer = await t.route("GET", "usage?month=2025-10", t.ownerKey);
        expect(answer.status).toBe(200);
        const body = (await answer.json()) as {
          meta: { monthTotal: Record<string, number> };
        };
        expect(body.meta.monthTotal).toEqual({
          runs: 6,
          tokensIn: 1_065,
          tokensOut: 18,
          estimatedCostMicroUsd: 1_157,
        });

        // One grouping at a time: its lines alone, paged and counted alone,
        // so a grouping after a long one is never left past the first page.
        const byPerson = await t.route(
          "GET",
          "usage?month=2025-10&by=person&limit=1",
          t.ownerKey
        );
        expect(byPerson.status).toBe(200);
        const people = (await byPerson.json()) as {
          items: { by: string }[];
          meta: { total: number; hasNext: boolean };
        };
        expect(people.items.map(item => item.by)).toEqual(["person"]);
        expect(people.meta).toMatchObject({ total: 2, hasNext: true });
      },
      SLOW
    );

    it(
      "rolls tasks whose names differ only in case or accents into totals of their own",
      async () => {
        const db = t.ledger().db;
        const now = new Date("2026-12-17T12:00:00.000Z");
        const old = {
          month: "2025-10",
          at: new Date("2025-10-05T09:00:00.000Z"),
        };
        // Four tasks MySQL's default collation compares as one or two names:
        // two runs of the first, one of each other, each its own cost.
        const runs: [string, number][] = [
          ["Summarize", 1],
          ["Summarize", 2],
          ["summarize", 40],
          ["décrire", 300],
          ["decrire", 5_000],
        ];
        for (const [taskName, costMicroUsd] of runs) {
          await t.seed({ ...old, taskName, costMicroUsd });
        }

        expect(
          await rollUpOldUsage(db, now, new Date(Date.now() + 60_000))
        ).toBe("done");

        const totals = (await db.select(usageMonthlyTable).all())
          .map(total => [
            total.taskName,
            wholeNumber(total.runs),
            wholeNumber(total.costMicroUsd),
          ])
          // By code point, as written, whatever the database's order.
          .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
        expect(totals).toEqual([
          ["Summarize", 2, 3],
          ["decrire", 1, 5_000],
          ["décrire", 1, 300],
          ["summarize", 1, 40],
        ]);
        expect(await t.rows()).toHaveLength(0);
      },
      SLOW
    );

    it(
      "adds a group to the total another pass made first, when that pass's insert took the group's key",
      async () => {
        const real = t.ledger().db;
        const now = new Date("2026-12-17T12:00:00.000Z");
        await t.seed({
          month: "2025-10",
          at: new Date("2025-10-05T09:00:00.000Z"),
          costMicroUsd: 30,
        });
        const group = {
          month: "2025-10",
          personId: t.ownerId,
          taskOwner: OWNER,
          taskName: "describe",
          provider: "stub",
          model: "small",
        };
        // The first try's insert of the group's total loses to another
        // pass's: it fails, its transaction rolls back, and the other pass's
        // total is there, committed, before the try after it.
        let lost = false;
        let othersMade = false;
        const racing = new Proxy(real, {
          get(target, property, receiver) {
            if (property !== "transaction") {
              const value: unknown = Reflect.get(target, property, receiver);
              return typeof value === "function" ? value.bind(target) : value;
            }
            const transaction: typeof real.transaction = async (
              work,
              options
            ) => {
              try {
                return await target.transaction(
                  tx =>
                    work(
                      lost
                        ? tx
                        : new Proxy(tx, {
                            get(inner, name, innerReceiver) {
                              if (name === "insert") {
                                const insert: typeof inner.insert =
                                  async () => {
                                    lost = true;
                                    throw new Error("the group's key is taken");
                                  };
                                return insert;
                              }
                              const value: unknown = Reflect.get(
                                inner,
                                name,
                                innerReceiver
                              );
                              return typeof value === "function"
                                ? value.bind(inner)
                                : value;
                            },
                          })
                    ),
                  options
                );
              } catch (error) {
                if (lost && !othersMade) {
                  othersMade = true;
                  await target.insert(usageMonthlyTable, {
                    ...group,
                    runs: 2,
                    tokensIn: 100,
                    tokensOut: 10,
                    costMicroUsd: 1_000,
                    groupKey: groupKeyOf(group),
                  });
                }
                throw error;
              }
            };
            return transaction;
          },
        });

        expect(
          await rollUpOldUsage(racing, now, new Date(Date.now() + 60_000))
        ).toBe("done");

        expect(lost).toBe(true);
        expect(
          (await real.select(usageMonthlyTable).all()).map(total => [
            wholeNumber(total.runs),
            wholeNumber(total.costMicroUsd),
          ])
        ).toEqual([[3, 1_030]]);
        expect(await t.rows()).toHaveLength(0);
      },
      SLOW
    );

    it(
      "stops a roll-up pass between two groups of one batch once its deadline passes, and leaves the rest for the next",
      async () => {
        const db = t.ledger().db;
        const now = new Date("2026-12-17T12:00:00.000Z");
        const old = {
          month: "2025-10",
          at: new Date("2025-10-05T09:00:00.000Z"),
        };
        // Three groups in one batch: three tasks of one person.
        for (const taskName of ["describe", "remembered", "unusable"]) {
          await t.seed({ ...old, taskName, costMicroUsd: 10 });
        }
        // The time is before the deadline for the batch and its first group,
        // and past it after.
        let read = 0;
        const deadline = new Date(1_000);
        const clock = () => {
          read += 1;
          return read <= 2 ? 0 : 2_000;
        };
        expect(await rollUpOldUsage(db, now, deadline, 500, clock)).toBe(
          "more"
        );
        expect(await db.select(usageMonthlyTable).all()).toHaveLength(1);
        expect(await t.rows()).toHaveLength(2);
        // The next pass carries on from what is left.
        expect(
          await rollUpOldUsage(db, now, new Date(Date.now() + 60_000))
        ).toBe("done");
        expect(await t.rows()).toHaveLength(0);
        expect(await db.select(usageMonthlyTable).all()).toHaveLength(3);
      },
      SLOW
    );

    it(
      "totals a month by task, person, model and provider, all labelled estimated, for those who manage the AI settings",
      async () => {
        const june = (day: string) => ({
          month: "2026-06",
          at: new Date(`2026-06-${day}T10:00:00.000Z`),
        });
        await t.seed({ ...june("01"), costMicroUsd: 1_000 });
        await t.seed({ ...june("02"), costMicroUsd: 2_500 });
        await t.seed({
          ...june("03"),
          taskOwner: "@test/media",
          taskName: "alt-text",
          provider: "openai",
          model: "gpt-6-luna",
          personId: "someone-else",
          costMicroUsd: null,
        });
        // Another month's run, which June's totals leave out.
        await t.seed({ costMicroUsd: 99_999 });

        const answer = await t.route("GET", "usage?month=2026-06", t.ownerKey);
        expect(answer.status).toBe(200);
        const body = (await answer.json()) as {
          items: Record<string, unknown>[];
          meta: Record<string, unknown>;
        };
        expect(body.meta).toMatchObject({
          month: "2026-06",
          monthTotal: {
            runs: 3,
            tokensIn: 15,
            tokensOut: 9,
            estimatedCostMicroUsd: 3_500,
          },
          // Two tasks, two people, two models and two providers.
          total: 8,
        });
        expect(String(body.meta["note"])).toMatch(/estimated/i);
        const line = (by: string, key: Record<string, unknown>) =>
          body.items.find(
            item =>
              item["by"] === by &&
              Object.entries(key).every(([name, value]) => item[name] === value)
          );
        expect(
          line("task", { taskOwner: OWNER, taskName: "describe" })
        ).toMatchObject({ runs: 2, estimatedCostMicroUsd: 3_500 });
        expect(line("person", { personId: "someone-else" })).toMatchObject({
          runs: 1,
          estimatedCostMicroUsd: 0,
        });
        expect(
          line("model", { provider: "openai", model: "gpt-6-luna" })
        ).toMatchObject({ runs: 1 });
        expect(line("provider", { provider: "stub" })).toMatchObject({
          runs: 2,
          tokensIn: 10,
          estimatedCostMicroUsd: 3_500,
        });

        // With no month asked for, the current UTC month.
        const current = (await (
          await t.route("GET", "usage", t.ownerKey)
        ).json()) as { meta: { month: string; monthTotal: { runs: number } } };
        expect(current.meta.month).toBe(new Date().toISOString().slice(0, 7));
        expect(current.meta.monthTotal.runs).toBe(1);

        const csv = await t.route("GET", "usage/csv?month=2026-06", t.ownerKey);
        expect(csv.status).toBe(200);
        expect(csv.headers.get("content-type")).toMatch(/^text\/csv/);
        const lines = (await csv.text()).split("\r\n").filter(Boolean);
        expect(lines[0]).toBe(
          "month,at,task_owner,task_name,task_version,provider,model,role,person_id,agent_id,started_by,job_id,result,runs,tokens_in,tokens_out,estimated_cost_micro_usd,estimated_cost_usd"
        );
        expect(lines).toHaveLength(4);
        // A task owner starts with "@", which a spreadsheet would run.
        expect(lines.slice(1).every(each => each.includes(",'@test/"))).toBe(
          true
        );
        expect(lines.find(each => each.includes("gpt-6-luna"))).toMatch(
          /,1,5,3,,$/
        );

        // Anyone else is refused, by core, before the route reads anything.
        for (const path of ["usage", "usage/csv"]) {
          expect((await t.route("GET", path, t.strangerKey)).status).toBe(403);
        }
      },
      SLOW
    );

    it(
      "records a run of one plugin's alt-text under its own owner, and none under the other's",
      async () => {
        expect(
          (await t.run("alt-text", { owner: "@test/media" })).code
        ).toBeNull();
        const rows = await t.rows();
        expect(rows.map(row => [row.taskOwner, row.taskName])).toEqual([
          ["@test/media", "alt-text"],
        ]);
      },
      SLOW
    );
  }
);
