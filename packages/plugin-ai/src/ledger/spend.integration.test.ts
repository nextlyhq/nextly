/**
 * The spend counters on a started site, on each dialect: kept under the
 * ledger's own UTC month, on a site whose time zone has already turned the
 * month; exact under runs fired at once, one counter per month and scope;
 * read by a budget in one statement; made again from the ledger after runs,
 * a settle and the roll-up, and after an import; and left as they are by a
 * settle, however often it is tried.
 *
 * What a counter should hold is worked out here, from the ledger's rows and
 * monthly totals as read, not by the code under test.
 */
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { AI_PLUGIN_NAME } from "../name";

import { countingDb, type Reads } from "./__tests__/counting-db";
import { pausedAtSecondAdd } from "./__tests__/paused-db";
import {
  OWNER,
  ROW_COST,
  startLedgerSite,
  type LedgerTestSite,
} from "./__tests__/site";
import { updateRunResult, writeLedgerRow } from "./record";
import { rollUpOldUsage } from "./rollup";
import {
  counterKeysOf,
  ensureCounters,
  monthSpends,
  rebuildSpend,
  scopeKey,
} from "./spend";
import { spendTable, usageMonthlyTable, usageTable } from "./tables";
import { wholeNumber } from "./totals";

const SLOW = 180_000;

/** A counter's value, as compared here. */
type Counted = Record<string, { runs: number; cost: number }>;

describe.each(getConfiguredTestDialects())(
  "the AI spend counters on %s",
  (dialect: TestDialect) => {
    let t: LedgerTestSite;
    const thisMonth = () => new Date().toISOString().slice(0, 7);

    beforeAll(async () => {
      t = await startLedgerSite(dialect);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    beforeEach(async () => {
      await t.clear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** `month`'s counters, by scope; refused when a scope has two rows. */
    async function counters(month: string): Promise<Counted> {
      const db = t.ledger().db;
      const rows = await db
        .select(spendTable)
        .where(eq(db.table(spendTable).month, month))
        .all();
      const counted: Counted = {};
      for (const row of rows) {
        expect(counted, `two counters for ${row.scope}`).not.toHaveProperty(
          row.scope
        );
        counted[row.scope] = {
          runs: wholeNumber(row.runs),
          cost: wholeNumber(row.costMicroUsd),
        };
      }
      // A counter at zero counts nothing: left out, as no run made it.
      return Object.fromEntries(
        Object.entries(counted).filter(([, value]) => value.runs > 0)
      );
    }

    /** What `month`'s ledger rows and monthly totals add up to, by scope. */
    async function fromLedger(month: string): Promise<Counted> {
      const db = t.ledger().db;
      const counted: Counted = {};
      const add = (
        run: { personId: string | null; taskOwner: string; taskName: string },
        runs: number,
        cost: number
      ) => {
        const keys = [
          "site",
          ...(run.personId === null ? [] : [`person:${run.personId}`]),
          scopeKey({ kind: "task", owner: run.taskOwner, name: run.taskName }),
        ];
        for (const key of keys) {
          const value = (counted[key] ??= { runs: 0, cost: 0 });
          value.runs += runs;
          value.cost += cost;
        }
      };
      for (const row of await db.select(usageTable).all()) {
        if (row.month === month) add(row, 1, wholeNumber(row.costMicroUsd));
      }
      for (const total of await db.select(usageMonthlyTable).all()) {
        if (total.month === month) {
          add(total, wholeNumber(total.runs), wholeNumber(total.costMicroUsd));
        }
      }
      return counted;
    }

    it(
      "counts a run under the ledger's UTC month at a month's end, on a site whose time zone has already turned it",
      async () => {
        await t.site
          .getService("generalSettingsService")
          .updateSettings({ timezone: "Pacific/Kiritimati" });
        // 20:00 on 31 December in UTC is 10:00 on 1 January on the site.
        const lastEvening = new Date("2026-12-31T20:00:00.000Z");
        expect(
          new Intl.DateTimeFormat("en-CA", {
            timeZone: "Pacific/Kiritimati",
            year: "numeric",
            month: "2-digit",
          }).format(lastEvening)
        ).toBe("2027-01");
        vi.useFakeTimers({ toFake: ["Date"], now: lastEvening });
        expect((await t.run("describe")).code).toBeNull();
        vi.setSystemTime(new Date("2027-01-01T00:00:01.000Z"));
        expect((await t.run("describe")).code).toBeNull();
        vi.useRealTimers();

        expect((await t.rows()).map(row => row.month).sort()).toEqual([
          "2026-12",
          "2027-01",
        ]);
        for (const month of ["2026-12", "2027-01"]) {
          expect(await counters(month)).toEqual(await fromLedger(month));
          expect((await counters(month))["site"]).toEqual({
            runs: 1,
            cost: ROW_COST,
          });
        }
      },
      SLOW
    );

    it.runIf(dialect === "sqlite")(
      "adds a counter that stays when another flow's transaction, open meanwhile on SQLite's one connection, rolls back",
      async () => {
        const db = t.ledger().db;
        let release = (): void => undefined;
        const held = new Promise<void>(resolve => {
          release = resolve;
        });
        // Another flow's transaction, open while the counter is made, which
        // then rolls back.
        const other = db
          .transaction(async tx => {
            await tx.select(usageTable).limit(1).all();
            await held;
            throw new Error("rolled back");
          })
          .then(
            () => "committed",
            () => "rolled back"
          );
        const ensuring = ensureCounters(db, "2026-08", ["site"]);
        // Time for whatever doesn't wait its turn to run inside it.
        await new Promise(resolve => setTimeout(resolve, 100));
        release();
        expect(await other).toBe("rolled back");
        await ensuring;
        const made = await db
          .select(spendTable)
          .where(eq(db.table(spendTable).month, "2026-08"))
          .all();
        expect(made.map(row => row.scope)).toEqual(["site"]);
      },
      SLOW
    );

    it(
      "counts runs fired at once exactly once each, with one counter per month and scope, read by a budget in one statement",
      async () => {
        const month = thisMonth();
        const people = ["person-a", "person-b", "person-c"];
        const settled = await Promise.all([
          // Whole runs through core, each its own transaction.
          ...Array.from({ length: 8 }, () => t.run("describe")),
          ...Array.from({ length: 8 }, () =>
            t.run("alt-text", { owner: "@test/media" })
          ),
          // Rows written as the usage step writes them, at the same time.
          ...Array.from({ length: 24 }, (_, index) =>
            t
              .seed({
                personId: people[index % people.length] ?? null,
                taskName: index % 2 === 0 ? "describe" : "remembered",
                costMicroUsd: 1_000 + index,
              })
              .then(() => ({ code: null }))
          ),
        ]);
        expect(settled.filter(each => each.code !== null)).toEqual([]);
        expect(await t.rows()).toHaveLength(40);

        const expected = await fromLedger(month);
        expect(expected["site"]?.runs).toBe(40);
        expect(await counters(month)).toEqual(expected);

        // A budget reads its spend in one statement of at most three rows,
        // whatever the month's runs.
        const reads: Reads = { statements: 0, rows: 0 };
        const spends = await monthSpends(
          countingDb(t.ledger().db, reads),
          month,
          [
            { kind: "site" },
            { kind: "person", personId: t.ownerId },
            { kind: "task", owner: OWNER, name: "describe" },
          ]
        );
        expect(reads).toEqual({ statements: 1, rows: 3 });
        expect(spends).toEqual([
          expected["site"]?.cost,
          expected[`person:${t.ownerId}`]?.cost,
          expected[scopeKey({ kind: "task", owner: OWNER, name: "describe" })]
            ?.cost,
        ]);
      },
      SLOW
    );

    it(
      "rebuilds the month while runs write to it, with no deadlock, and ends equal to the ledger",
      async () => {
        const month = thisMonth();
        const db = t.ledger().db;
        // The counters exist first, so every rebuild has some to lock.
        expect((await t.run("describe")).code).toBeNull();
        for (let round = 0; round < 4; round += 1) {
          const settled = await Promise.allSettled([
            ...Array.from({ length: 6 }, () => t.run("describe")),
            ...Array.from({ length: 6 }, (_, index) =>
              t.seed({
                personId: index % 2 === 0 ? t.ownerId : "person-b",
                costMicroUsd: 100 + index,
              })
            ),
            rebuildSpend(db, month),
            rebuildSpend(db, month),
          ]);
          const failed = settled.flatMap(each =>
            each.status === "rejected" ? [String(each.reason)] : []
          );
          expect(failed).toEqual([]);
          for (const each of settled) {
            if (
              each.status === "fulfilled" &&
              typeof each.value === "object" &&
              each.value !== null &&
              "code" in each.value
            ) {
              expect(each.value.code).toBeNull();
            }
          }
        }
        expect(await counters(month)).toEqual(await fromLedger(month));
      },
      SLOW
    );

    /** Whether a statement on this suite's database is waiting for a row lock now. */
    async function waitingForALock(): Promise<boolean> {
      const [row] = await t.site.adapter.executeQuery<{ waiting: unknown }>(
        dialect === "mysql"
          ? "SELECT COUNT(*) AS waiting FROM performance_schema.data_lock_waits w JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID WHERE l.OBJECT_SCHEMA = DATABASE()"
          : "SELECT COUNT(*) AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      );
      return Number(row?.waiting) > 0;
    }

    // Row locks are what is under test, so not on SQLite, which runs one
    // writer at a time.
    it.runIf(dialect !== "sqlite")(
      "rebuilds a month of many counters while a run holds its first one, taking them in the run's order",
      async () => {
        const month = thisMonth();
        const db = t.ledger().db;
        const run = {
          personId: "person-00",
          taskOwner: OWNER,
          taskName: "describe",
        };
        // Made as a site makes them: the run's own first, in the order its
        // first write makes them (the site's, its person's, its task's), then
        // twenty other people's. Ids sort in the order rows are made, so by
        // id the site's counter comes before the run's person's, the reverse
        // of the order of their scopes. Enough counters that MySQL reads the
        // month by its whole table, in the order of the ids.
        await ensureCounters(db, month, counterKeysOf(run));
        await ensureCounters(
          db,
          month,
          Array.from(
            { length: 20 },
            (_, index) => `person:person-${String(index + 1).padStart(2, "0")}`
          )
        );
        await t.seed({ personId: "person-01", costMicroUsd: 700 });
        await db
          .update(spendTable, { runs: 999, costMicroUsd: 1 })
          .where(eq(db.table(spendTable).month, month));

        // A run's write, stopped after its first add: it holds its person's
        // counter and is about to take the site's.
        const paused = pausedAtSecondAdd(db);
        const written = writeLedgerRow(paused.db, {
          at: new Date(),
          month,
          taskOwner: run.taskOwner,
          taskName: run.taskName,
          taskVersion: 1,
          provider: "stub",
          model: "small",
          role: "fast",
          tokensIn: 5,
          tokensOut: 3,
          costMicroUsd: 500,
          personId: run.personId,
          agentId: null,
          startedBy: "api",
          jobId: null,
          result: "kept",
        }).then(
          () => null,
          (error: unknown) => error
        );
        await paused.stopped;

        let rebuildEnded = false;
        const rebuilt = rebuildSpend(db, month).then(
          () => null,
          (error: unknown) => error
        );
        void rebuilt.then(() => {
          rebuildEnded = true;
        });
        // The rebuild reaches the counter the run holds and waits for it.
        let waited = false;
        for (
          let tries = 0;
          tries < 500 && !waited && !rebuildEnded;
          tries += 1
        ) {
          waited = await waitingForALock();
          if (!waited) await new Promise(resolve => setTimeout(resolve, 20));
        }
        // The run takes the site's counter, as its next add does.
        paused.go();

        const failed = [await written, await rebuilt].flatMap(each =>
          each === null ? [] : [String(each)]
        );
        expect(failed).toEqual([]);
        expect(waited, "the rebuild waited for the run's counter").toBe(true);
        expect(await counters(month)).toEqual(await fromLedger(month));
      },
      SLOW
    );

    it(
      "leaves the counters as they are when a waiting run is settled, and again when the settle is tried twice",
      async () => {
        const month = thisMonth();
        await t.seed({ costMicroUsd: 2_000 });
        const waiting = await t.seed({ costMicroUsd: 500, result: "waiting" });
        const before = await counters(month);
        expect(before["site"]).toEqual({ runs: 2, cost: 2_500 });

        const db = t.ledger().db;
        expect(await updateRunResult(db, waiting, "kept")).toBe(true);
        expect(await counters(month)).toEqual(before);
        expect(await updateRunResult(db, waiting, "kept")).toBe(false);
        expect(await updateRunResult(db, waiting, "discarded")).toBe(false);
        expect(await counters(month)).toEqual(before);
        expect(await counters(month)).toEqual(await fromLedger(month));
      },
      SLOW
    );

    it(
      "makes the counters again from the ledger after runs, after a settle and after the roll-up",
      async () => {
        const month = thisMonth();
        const db = t.ledger().db;
        const spoil = () =>
          db
            .update(spendTable, { runs: 999, costMicroUsd: 1 })
            .where(eq(db.table(spendTable).month, month));

        expect((await t.run("describe")).code).toBeNull();
        await t.seed({ personId: null, costMicroUsd: 7 });
        const waiting = await t.seed({ costMicroUsd: 300, result: "waiting" });
        const afterRuns = await fromLedger(month);
        await spoil();
        await rebuildSpend(db, month);
        expect(await counters(month)).toEqual(afterRuns);

        expect(await updateRunResult(db, waiting, "discarded")).toBe(true);
        await spoil();
        await rebuildSpend(db, month);
        expect(await counters(month)).toEqual(afterRuns);

        // Rolled into monthly totals, as 13 full months later.
        await rollUpOldUsage(
          db,
          new Date(Date.now() + 450 * 86_400_000),
          new Date(Date.now() + 60_000)
        );
        expect(await t.rows()).toHaveLength(0);
        expect(await counters(month)).toEqual(afterRuns);
        await spoil();
        // Every month, as an import's rebuild asks.
        await rebuildSpend(db);
        expect(await counters(month)).toEqual(afterRuns);
      },
      SLOW
    );

    it(
      "keeps the counters out of every archive, and makes them again when an import ends",
      async () => {
        const month = thisMonth();
        expect((await t.run("describe")).code).toBeNull();
        const kit = archiveTestKit(t.site);
        // Declared derived: an archive leaves it out, and core asks the
        // package to make it again once an import or restore ends.
        expect([...kit.archives.derivedTables]).toEqual(["ai__spend"]);
        expect(
          kit.archives.plugins.find(each => each.plugin === AI_PLUGIN_NAME)
            ?.declaration.derived
        ).toEqual({ tables: ["spend"] });
        for (const profile of [
          { kind: "export" as const, includePersonal: true },
          { kind: "backup" as const },
        ]) {
          const { parts } = await kit.export(profile);
          expect(parts.filter(part => part.name === "spend")).toEqual([]);
        }

        const db = t.ledger().db;
        const expected = await fromLedger(month);
        await db
          .update(spendTable, { runs: 999, costMicroUsd: 1 })
          .where(eq(db.table(spendTable).month, month));
        const rebuilt = await kit.rebuild({
          runId: "import-1",
          kind: "import",
        });
        expect(rebuilt.failed).toEqual([]);
        expect(rebuilt.rebuilt).toContain(AI_PLUGIN_NAME);
        expect(await counters(month)).toEqual(expected);
      },
      SLOW
    );
  }
);
