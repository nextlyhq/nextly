/**
 * Monthly budgets on a started site, on each dialect: none by default; a run
 * whose estimate would take the site's, its person's or its task's budget
 * past its limit refused before anything is sent, one that just fits let
 * through; a model with no price refused while a budget applies; the Inbox
 * told once at 80% and once at 100%, and the alerts closed when the budget
 * is raised; "Test my key" held to the budgets like any run; a run whose
 * gathered input no longer fits refused before it is sent; and the answer's
 * size capped while a budget applies.
 */
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  ESTIMATE,
  OWNER,
  PRICE,
  ROW_COST,
  startLedgerSite,
  type LedgerTestSite,
} from "../ledger/__tests__/site";
import { secondsUntilNextMonth, startsAgainOn } from "../ledger/month";
import { nightlyPass } from "../ledger/nightly";
import { spendTable } from "../ledger/tables";
import { settings } from "../schema/tables";
import { AI_PLUGIN_NAME } from "../name";

import { BUDGET_NOTICE_KEY } from "./notices";

const SLOW = 180_000;
const NONE = { site: null, perPerson: null, tasks: [] };
/** What this month's runs have spent before each edge: $40. */
const SPENT = 40_000_000;

describe.each(getConfiguredTestDialects())(
  "AI budgets on %s",
  (dialect: TestDialect) => {
    let t: LedgerTestSite;
    const month = () => new Date().toISOString().slice(0, 7);

    beforeAll(async () => {
      t = await startLedgerSite(dialect);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    beforeEach(async () => {
      await t.clear();
    });

    /** Saves `budgets` through the AI settings' route, as the owner. */
    async function setBudgets(budgets: unknown): Promise<void> {
      const saved = await t.route("PUT", "budgets", t.ownerKey, budgets);
      expect(saved.status).toBe(200);
    }

    it(
      "sets no budget on a new site, and takes budgets only from those who manage the AI settings",
      async () => {
        const read = await t.route("GET", "budgets", t.ownerKey);
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual(NONE);
        // With no budget, a run goes ahead whatever the month has spent.
        await t.seed({ costMicroUsd: 999_000_000 });
        expect((await t.run("describe")).code).toBeNull();

        expect(
          (await t.route("PUT", "budgets", t.strangerKey, { ...NONE, site: 1 }))
            .status
        ).toBe(403);
        expect((await t.route("GET", "budgets", t.strangerKey)).status).toBe(
          403
        );
        expect(
          await (await t.route("GET", "budgets", t.ownerKey)).json()
        ).toEqual(NONE);
      },
      SLOW
    );

    it(
      "records each budget and price save in the activity log: who, and what to",
      async () => {
        type Row = {
          id: string;
          kind: string;
          actor_user_id?: string;
          actorUserId?: string;
          metadata: unknown;
        };
        const auditRows = () =>
          t.site.adapter.executeQuery<Row>("SELECT * FROM audit_log");
        // Earlier cases saved budgets too: only this case's rows are read.
        const earlier = new Set((await auditRows()).map(row => String(row.id)));
        await setBudgets({
          site: "20",
          perPerson: null,
          tasks: [{ owner: OWNER, name: "describe", limitUsd: 5 }],
        });
        // The site's own prices, put back at the end: the cases after this
        // one price their runs with them.
        const kept = (await (
          await t.route("GET", "prices", t.ownerKey)
        ).json()) as {
          overrides: {
            provider: string;
            model: string;
            inUsdPerMillion: string;
            outUsdPerMillion: string;
          }[];
        };
        const priced = await t.route("PUT", "prices", t.ownerKey, {
          overrides: [
            {
              provider: "openai",
              model: "gpt-unlisted",
              inUsdPerMillion: 1,
              outUsdPerMillion: 2,
            },
          ],
        });
        expect(priced.status).toBe(200);

        const saved = (await auditRows())
          .filter(row => !earlier.has(String(row.id)))
          .map(row => ({
            kind: row.kind,
            actor: row.actor_user_id ?? row.actorUserId,
            metadata:
              typeof row.metadata === "string"
                ? (JSON.parse(row.metadata) as unknown)
                : row.metadata,
          }))
          .sort((a, b) => a.kind.localeCompare(b.kind));
        expect(saved).toEqual([
          {
            kind: "nextlyhq-plugin-ai.budgets-saved",
            actor: t.ownerId,
            metadata: {
              siteUsd: "20",
              perPersonUsd: "none",
              taskBudgets: 1,
              via: "api",
            },
          },
          {
            kind: "nextlyhq-plugin-ai.prices-saved",
            actor: t.ownerId,
            metadata: { prices: 1, via: "api" },
          },
        ]);
        const restored = await t.route("PUT", "prices", t.ownerKey, {
          overrides: kept.overrides.map(each => ({
            provider: each.provider,
            model: each.model,
            inUsdPerMillion: each.inUsdPerMillion,
            outUsdPerMillion: each.outUsdPerMillion,
          })),
        });
        expect(restored.status).toBe(200);
      },
      SLOW
    );

    // Each budget at its edge: this month's spend and the run's estimate
    // reaching the limit exactly goes ahead; a micro-dollar less refuses.
    const edges = [
      {
        budget: "site",
        words: "the site's monthly AI budget",
        set: (limitUsd: string) => ({ ...NONE, site: limitUsd }),
        // Every run counts against the site's.
        others: [] as {
          taskOwner?: string;
          taskName?: string;
          personId?: string;
        }[],
      },
      {
        budget: "person",
        words: "your monthly AI budget",
        set: (limitUsd: string) => ({ ...NONE, perPerson: limitUsd }),
        // Another person's spend is theirs, not the owner's.
        others: [{ personId: "someone-else" }],
      },
      {
        budget: "task",
        words: "this task's monthly AI budget",
        set: (limitUsd: string) => ({
          ...NONE,
          tasks: [{ owner: OWNER, name: "describe", limitUsd }],
        }),
        // Another plugin's task is another task.
        others: [{ taskOwner: "@test/media", taskName: "alt-text" }],
      },
    ];
    for (const edge of edges) {
      it(
        `holds a run to ${edge.words}: just over is refused before anything is sent, just within goes ahead`,
        async () => {
          try {
            await t.seed({ costMicroUsd: SPENT });
            for (const other of edge.others) {
              await t.seed({ ...other, costMicroUsd: 100_000_000 });
            }
            const rowsBefore = (await t.rows()).length;
            const sentBefore = t.models.requests.length;

            await setBudgets(edge.set("43.999999"));
            const refused = await t.run("describe");
            expect(refused.code).toBe("AI_BUDGET_USED_UP");
            // A quota that frees itself on the 1st: 429, with Retry-After.
            expect(refused.status).toBe(429);
            expect(
              Math.abs(
                (refused.retryAfterSeconds ?? 0) -
                  secondsUntilNextMonth(new Date())
              )
            ).toBeLessThan(30);
            expect(refused.message).toContain(edge.words);
            if (edge.budget === "person") {
              // The person's own budget is their own spend: its amounts.
              expect(refused.message).toContain(
                "$40.00 of $44.00 is used this month (estimated)"
              );
            } else {
              // The site's and a task's spend is everyone's: no amount.
              expect(refused.message).not.toMatch(/\$\d/);
            }
            // No amount in the answer's data, whichever budget refused it.
            expect(refused.publicData).toEqual({
              retryAfterSeconds: refused.retryAfterSeconds,
            });
            expect(refused.message).toContain(
              `starts again on ${startsAgainOn(month())} (UTC)`
            );
            // Refused before anything was sent, and spent nothing.
            expect(t.models.requests.length).toBe(sentBefore);
            expect(await t.rows()).toHaveLength(rowsBefore);

            await setBudgets(edge.set(String((SPENT + ESTIMATE) / 1_000_000)));
            expect((await t.run("describe")).code).toBeNull();
            expect(t.models.requests.length).toBe(sentBefore + 1);
            expect(await t.rows()).toHaveLength(rowsBefore + 1);
          } finally {
            await setBudgets(NONE);
          }
        },
        SLOW
      );
    }

    it(
      "refuses a run a budget applies to while its model has no price, and runs it once priced at zero",
      async () => {
        try {
          await setBudgets({ ...NONE, site: 1_000 });
          const unpriced = await t.route("PUT", "prices", t.ownerKey, {
            overrides: [],
          });
          expect(unpriced.status).toBe(200);
          const sentBefore = t.models.requests.length;
          const refused = await t.run("describe");
          expect(refused.code).toBe("AI_MODEL_NOT_PRICED");
          expect(refused.message).toContain(
            "a local model can be given a price of zero"
          );
          expect(t.models.requests.length).toBe(sentBefore);
          expect(await t.rows()).toHaveLength(0);

          await t.route("PUT", "prices", t.ownerKey, {
            overrides: [
              {
                provider: "stub",
                model: "small",
                inUsdPerMillion: 0,
                outUsdPerMillion: 0,
              },
            ],
          });
          expect((await t.run("describe")).code).toBeNull();
          expect((await t.rows()).map(row => Number(row.costMicroUsd))).toEqual(
            [0]
          );
        } finally {
          await t.route("PUT", "prices", t.ownerKey, PRICE);
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "refuses, before anything is sent, a run whose gathered input takes it past a budget its first estimate fit",
      async () => {
        try {
          // $40 spent of $44: a run at the first estimate ($4) just fits.
          await t.seed({ costMicroUsd: SPENT });
          await setBudgets({
            ...NONE,
            site: String((SPENT + ESTIMATE) / 1_000_000),
          });
          const sentBefore = t.models.requests.length;
          const rowsBefore = (await t.rows()).length;

          // 20,000 characters of input: 5,000 tokens in at $0.001 each, and
          // the 1,000 out allowed at $0.002 each, $7 in all, past the $4 left.
          const refused = await t.run("describe", { hint: "x".repeat(20_000) });
          expect(refused.code).toBe("AI_BUDGET_USED_UP");
          expect(refused.message).toContain("Nothing was sent to a model.");
          expect(t.models.requests.length).toBe(sentBefore);
          expect(await t.rows()).toHaveLength(rowsBefore);

          // A short input fits as the first estimate said.
          expect((await t.run("describe")).code).toBeNull();
          expect(t.models.requests.length).toBe(sentBefore + 1);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "caps the answer at the output the budget priced while a budget applies, and leaves it uncapped while none does",
      async () => {
        try {
          const sentBefore = t.models.requests.length;
          expect((await t.run("describe")).code).toBeNull();
          await setBudgets({ ...NONE, site: 1_000 });
          expect((await t.run("describe")).code).toBeNull();

          const sent = t.models.requests.slice(sentBefore);
          expect(sent).toHaveLength(2);
          // With no budget, no cap: the provider's own limit applies.
          expect(sent[0]?.body).not.toHaveProperty("max_tokens");
          // With one, the 1,000 tokens out the run was priced at.
          expect(sent[1]?.body.max_tokens).toBe(1_000);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "tells those who manage the AI settings once at 80% and once at 100%, holds Test my key to the budget like any run, and closes the alerts when the budget is raised",
      async () => {
        const alerts = async (open?: boolean) =>
          (
            await t.site.nextly.notices.find({
              userId: t.ownerId,
              tab: "alerts",
              kind: BUDGET_NOTICE_KEY,
              ...(open === undefined ? {} : { open }),
            })
          ).items;
        /** The site budget's alerts, open or fixed. */
        const siteAlerts = async () =>
          (await alerts()).filter(each =>
            each.title.startsWith("The site's monthly AI budget")
          );
        try {
          // The alerts earlier cases raised were fixed when their budgets
          // were removed.
          expect(await alerts(true)).toEqual([]);

          // A $100 budget with $79.995 spent: the next run's row crosses 80%.
          await setBudgets({ ...NONE, site: 100 });
          await t.seed({ costMicroUsd: 79_995_000 });
          expect((await t.run("describe")).code).toBeNull();
          expect((await alerts(true)).map(each => each.title)).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
          // Recorded again by the next run: still one alert, the one the
          // site's earlier budget raised, open again for this limit.
          expect((await t.run("describe")).code).toBeNull();
          expect(await siteAlerts()).toHaveLength(1);

          // $99.995 spent: a run's estimate no longer fits, so it is refused.
          await t.seed({
            costMicroUsd: 99_995_000 - 79_995_000 - 2 * ROW_COST,
          });
          expect((await t.run("describe")).code).toBe("AI_BUDGET_USED_UP");
          // "Test my key" is held to the budget like any run: refused, with
          // nothing sent and nothing spent.
          const sentBefore = t.models.requests.length;
          expect((await t.run("test", { owner: AI_PLUGIN_NAME })).code).toBe(
            "AI_BUDGET_USED_UP"
          );
          expect(t.models.requests.length).toBe(sentBefore);
          expect(
            (await t.rows()).filter(row => row.taskOwner === AI_PLUGIN_NAME)
          ).toEqual([]);

          // No run can take the month past its limit, as each is refused
          // short of it; lowered to what is used, the budget is 100% used,
          // and the save tells of it.
          await setBudgets({ ...NONE, site: 99.995 });
          const open = await alerts(true);
          expect(open.map(each => each.title).sort()).toEqual([
            "The site's monthly AI budget is 100% used",
            "The site's monthly AI budget is 80% used",
          ]);
          const usage = (await (
            await t.route("GET", "usage", t.ownerKey)
          ).json()) as {
            meta: { budgets: Record<string, unknown>[] };
          };
          expect(usage.meta.budgets).toEqual([
            {
              budget: "site",
              limitMicroUsd: 99_995_000,
              estimatedUsedMicroUsd: 99_995_000,
              percent: 100,
              marksReached: [80, 100],
            },
          ]);

          // Raised above what is used: both alerts are fixed.
          await setBudgets({ ...NONE, site: 500 });
          expect(await alerts(true)).toEqual([]);
          expect(await siteAlerts()).toHaveLength(2);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    /** The budget alerts open for the owner, by title. */
    async function openAlerts(): Promise<string[]> {
      return (
        await t.site.nextly.notices.find({
          userId: t.ownerId,
          tab: "alerts",
          kind: BUDGET_NOTICE_KEY,
          open: true,
        })
      ).items
        .map(each => each.title)
        .sort();
    }

    it(
      "records an alert once, from the run that crossed the mark, and nothing from the runs after it",
      async () => {
        const notices = t.ledger().notices;
        if (notices === undefined) throw new Error("the Inbox isn't reachable");
        const record = vi.spyOn(notices, "record");
        try {
          await setBudgets({ ...NONE, site: 100 });
          await t.seed({ costMicroUsd: 79_995_000 });
          record.mockClear();
          for (let run = 0; run < 5; run += 1) {
            expect((await t.run("describe")).code).toBeNull();
          }
          expect(record).toHaveBeenCalledTimes(1);
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
        } finally {
          record.mockRestore();
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "leaves a standing alert as it is when a save changes only another budget",
      async () => {
        const notices = t.ledger().notices;
        if (notices === undefined) throw new Error("the Inbox isn't reachable");
        const record = vi.spyOn(notices, "record");
        try {
          await t.seed({ costMicroUsd: 85_000_000 });
          await setBudgets({ ...NONE, site: 100 });
          const siteAlert = async () =>
            (
              await t.site.nextly.notices.find({
                userId: t.ownerId,
                tab: "alerts",
                kind: BUDGET_NOTICE_KEY,
              })
            ).items.find(each =>
              each.title.startsWith("The site's monthly AI budget")
            );
          const standing = await siteAlert();
          expect(standing?.resolvedAt).toBeNull();
          await t.site.nextly.notices.markRead({
            userId: t.ownerId,
            all: true,
            tab: "alerts",
          });
          const read = await siteAlert();
          expect(read?.readAt).not.toBeNull();
          const siteData = record.mock.calls.at(-1)?.[1].data;
          record.mockClear();

          // Only a task's budget is added; the site's is left as it was.
          await setBudgets({
            ...NONE,
            site: 100,
            tasks: [{ owner: OWNER, name: "describe", limitUsd: 500 }],
          });

          // Whatever the save recorded for the site's alert is the same
          // snapshot, so the alert stands as it was: read, not moved.
          for (const [, input] of record.mock.calls) {
            if (input.subjectId === standing?.subject.id) {
              expect(input.data).toEqual(siteData);
            }
          }
          const after = await siteAlert();
          expect(after?.id).toBe(read?.id);
          expect(after?.readAt).toEqual(read?.readAt);
          expect(after?.updatedAt).toEqual(read?.updatedAt);
          expect(after?.resolvedAt).toBeNull();
        } finally {
          record.mockRestore();
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "never closes the standing alert of a budget a save leaves alone, whatever spend the save read",
      async () => {
        const db = t.ledger().db;
        try {
          await t.seed({ costMicroUsd: 85_000_000 });
          await setBudgets({ ...NONE, site: 100 });
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
          // A read the runs have overtaken: during the save, the counters
          // read as they stood before any run.
          const real = db.select.bind(db);
          const select = vi.spyOn(db, "select").mockImplementation(table => {
            const builder = real(table);
            if (table !== spendTable) return builder;
            return new Proxy(builder, {
              get: (target, key) =>
                key === "where"
                  ? (...args: Parameters<typeof target.where>) => {
                      const narrowed = target.where(...args);
                      return new Proxy(narrowed, {
                        get: (inner, innerKey) =>
                          innerKey === "all"
                            ? async () =>
                                (await inner.all()).map(row => ({
                                  ...row,
                                  costMicroUsd: 0,
                                }))
                            : Reflect.get(inner, innerKey),
                      });
                    }
                  : Reflect.get(target, key),
            });
          });
          try {
            await setBudgets({
              ...NONE,
              site: 100,
              tasks: [{ owner: OWNER, name: "describe", limitUsd: 500 }],
            });
          } finally {
            select.mockRestore();
          }
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "opens an alert again when a raised budget is lowered back to the limit it was raised from",
      async () => {
        try {
          await t.seed({ costMicroUsd: 85_000_000 });
          // Saved below what is used: the save itself raises the alert.
          await setBudgets({ ...NONE, site: 100 });
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
          // Raised above it: fixed.
          await setBudgets({ ...NONE, site: 500 });
          expect(await openAlerts()).toEqual([]);
          // Lowered back to the same limit, spend still past 80%: open again.
          await setBudgets({ ...NONE, site: 100 });
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "alerts a person's budget on a save that sets it below what the person has used this month",
      async () => {
        try {
          await t.seed({ costMicroUsd: 90_000_000 });
          await setBudgets({ ...NONE, perPerson: 100 });
          expect(await openAlerts()).toEqual([
            `The monthly AI budget of the person ${t.ownerId} is 80% used`,
          ]);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "replaces budgets it can't read on a save, while runs are refused until then",
      async () => {
        const db = t.ledger().db;
        try {
          await setBudgets({ ...NONE, site: 100 });
          await db
            .update(settings, { value: { not: "budgets" } })
            .where(eq(db.table(settings).key, "budgets"));
          // Fail-closed: a run with budgets that can't be read is refused.
          const refused = await t.run("describe");
          expect(refused.status).toBe(503);
          expect((await t.route("GET", "budgets", t.ownerKey)).status).toBe(
            503
          );

          // A save is how they are mended: each limit set afresh.
          await setBudgets({ ...NONE, site: 50 });
          const saved = (await (
            await t.route("GET", "budgets", t.ownerKey)
          ).json()) as { site: { limitMicroUsd: number } | null };
          expect(saved.site?.limitMicroUsd).toBe(50_000_000);
          expect((await t.run("describe")).code).toBeNull();
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "keeps a save that went through when its alerts' catch-up can't read the month's people",
      async () => {
        const db = t.ledger().db;
        const real = db.select.bind(db);
        const select = vi.spyOn(db, "select").mockImplementation(table => {
          if (table === spendTable) throw new Error("the counters are away");
          return real(table);
        });
        try {
          const saved = await t.route("PUT", "budgets", t.ownerKey, {
            ...NONE,
            site: 100,
          });
          expect(saved.status).toBe(200);
        } finally {
          select.mockRestore();
        }
        expect(
          await (await t.route("GET", "budgets", t.ownerKey)).json()
        ).toEqual({
          site: { limitMicroUsd: 100_000_000, limitUsd: "100" },
          perPerson: null,
          tasks: [],
        });
        await setBudgets(NONE);
      },
      SLOW
    );

    it(
      "records, in the nightly pass, a mark a run crossed whose alert couldn't be written",
      async () => {
        const notices = t.ledger().notices;
        if (notices === undefined) throw new Error("the Inbox isn't reachable");
        try {
          await setBudgets({ ...NONE, site: 100 });
          await t.seed({ costMicroUsd: 79_995_000 });
          const record = vi
            .spyOn(notices, "record")
            .mockRejectedValueOnce(new Error("the Inbox is away"));
          // The run crosses 80%; its alert can't be written, the run stands.
          expect((await t.run("describe")).code).toBeNull();
          record.mockRestore();
          expect(await openAlerts()).toEqual([]);
          // Later runs don't cross the mark again, so none records it.
          expect((await t.run("describe")).code).toBeNull();
          expect(await openAlerts()).toEqual([]);

          await nightlyPass(
            t.ledger(),
            t.runtime(),
            new Date(),
            new Date(Date.now() + 60_000)
          );
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "skips the alerts catch-up when the nightly pass has no time left, and catches up in the next pass",
      async () => {
        const notices = t.ledger().notices;
        if (notices === undefined) throw new Error("the Inbox isn't reachable");
        try {
          await setBudgets({ ...NONE, site: 100 });
          await t.seed({ costMicroUsd: 79_995_000 });
          const record = vi
            .spyOn(notices, "record")
            .mockRejectedValueOnce(new Error("the Inbox is away"));
          expect((await t.run("describe")).code).toBeNull();
          record.mockRestore();
          expect(await openAlerts()).toEqual([]);

          // A pass whose time is up: no catch-up, and more left to do, from
          // the first budget.
          const left = await nightlyPass(
            t.ledger(),
            t.runtime(),
            new Date(),
            new Date(0)
          );
          expect(left).toEqual({
            left: "more",
            alerts: { month: month(), after: null },
          });
          expect(await openAlerts()).toEqual([]);

          // The next pass, queued for it, catches up.
          expect(
            await nightlyPass(
              t.ledger(),
              t.runtime(),
              new Date(),
              new Date(Date.now() + 60_000),
              left.left === "more" ? left.alerts : null
            )
          ).toEqual({ left: "done" });
          expect(await openAlerts()).toEqual([
            "The site's monthly AI budget is 80% used",
          ]);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );

    it(
      "carries the alerts catch-up on across passes when each pass has time for one budget, until every budget is caught up",
      async () => {
        const tasks = ["describe", "remembered", "unusable"];
        try {
          // Four budgets, each past its 80% mark once the spend below is in,
          // with no alert recorded for any: the spend is written as the
          // ledger writes it, with no run to record one.
          await setBudgets({
            ...NONE,
            site: 30,
            tasks: tasks.map(name => ({ owner: OWNER, name, limitUsd: 10 })),
          });
          for (const taskName of tasks) {
            await t.seed({ taskName, costMicroUsd: 9_000_000 });
          }
          expect(await openAlerts()).toEqual([]);

          // Each pass's time runs out after its first budget: the roll-up's
          // read of the time, the catch-up's before it starts, and its read
          // before the first budget come before the deadline, the next after.
          let from: Parameters<typeof nightlyPass>[4] = null;
          let passes = 0;
          // At most ten passes, so a catch-up that never gets on stops here.
          while (passes < 10) {
            passes += 1;
            let reads = 0;
            const clock = () => {
              reads += 1;
              return reads <= 3 ? 0 : 2_000;
            };
            const pass = await nightlyPass(
              t.ledger(),
              t.runtime(),
              new Date(),
              new Date(1_000),
              from,
              clock
            );
            if (pass.left === "done") break;
            from = pass.alerts;
          }

          expect(await openAlerts()).toEqual([
            ...tasks.map(
              name =>
                `The monthly AI budget of the task ${OWNER}/${name} is 80% used`
            ),
            "The site's monthly AI budget is 80% used",
          ]);
          // One budget a pass: the fourth pass caught up the last and was done.
          expect(passes).toBe(4);
        } finally {
          await setBudgets(NONE);
        }
      },
      SLOW
    );
  }
);
