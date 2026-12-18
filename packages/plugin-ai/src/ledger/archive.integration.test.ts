/**
 * The ledger in a backup, on each dialect: its rows and monthly totals,
 * and the budgets and model prices, carried, a page at a time, in this
 * site's own backup and never in an export to another site; restored into
 * a database that holds none of them but a monthly total of its own for an
 * archived total's group, which the archived one replaces, twice over to no
 * other effect; and
 * the spend counters made again from what was restored when core ends the
 * restore. The other AI settings stay out of the archive, as before.
 */
import { eq, inArray } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { AI_PLUGIN_NAME } from "../name";
import { settings } from "../schema/tables";

import { startLedgerSite, type LedgerTestSite } from "./__tests__/site";
import { rollUpOldUsage } from "./rollup";
import { spendTable, usageMonthlyTable } from "./tables";
import { wholeNumber, type MonthlyRowRead } from "./totals";

const SLOW = 300_000;
const LEDGER = ["usage", "usage_monthly", "settings"];
const BUDGETS = {
  site: 250,
  perPerson: 40,
  tasks: [{ owner: "@test/ledger", name: "describe", limitUsd: "12.5" }],
};
const NEVER_SEND = { fields: [{ collection: "posts", field: "title" }] };

/** The writer role as the AI settings show it. */
function writerOf(settingsView: unknown): unknown {
  return (settingsView as { roles: Record<string, unknown> }).roles["writer"];
}

/** A package route's JSON answer, as the owner. */
async function read(t: LedgerTestSite, path: string): Promise<unknown> {
  return (await t.route("GET", path, t.ownerKey)).json();
}

/** What the ledger holds, in a form two databases can be compared by. */
async function ledgerOf(t: LedgerTestSite) {
  const db = t.ledger().db;
  const rows = (await t.rows())
    .map(row => ({
      id: row.id,
      at: new Date(row.at).toISOString(),
      month: row.month,
      task: `${row.taskOwner}/${row.taskName}`,
      taskVersion: row.taskVersion,
      provider: row.provider,
      model: row.model,
      role: row.role,
      tokens: [wholeNumber(row.tokensIn), wholeNumber(row.tokensOut)],
      cost: row.costMicroUsd === null ? null : wholeNumber(row.costMicroUsd),
      personId: row.personId,
      agentId: row.agentId,
      startedBy: row.startedBy,
      jobId: row.jobId,
      result: row.result,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const totals = (await db.select(usageMonthlyTable).all())
    .map(total => ({
      id: total.id,
      month: total.month,
      personId: total.personId,
      task: `${total.taskOwner}/${total.taskName}`,
      runs: wholeNumber(total.runs),
      cost: wholeNumber(total.costMicroUsd),
      groupKey: total.groupKey,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const counters: Record<string, { runs: number; cost: number }> = {};
  for (const month of ["2020-01", new Date().toISOString().slice(0, 7)]) {
    const held = await db
      .select(spendTable)
      .where(eq(db.table(spendTable).month, month))
      .all();
    for (const counter of held) {
      if (wholeNumber(counter.runs) === 0) continue;
      counters[`${month} ${counter.scope}`] = {
        runs: wholeNumber(counter.runs),
        cost: wholeNumber(counter.costMicroUsd),
      };
    }
  }
  return { rows, totals, counters };
}

describe.each(getConfiguredTestDialects())(
  "the AI usage ledger in a backup on %s",
  (dialect: TestDialect) => {
    it(
      "restores the ledger and its monthly totals, replacing a total the database holds for an archived total's group, and makes the counters again from them",
      async () => {
        const source = await startLedgerSite(dialect);
        let carried: unknown;
        let held: Awaited<ReturnType<typeof ledgerOf>>;
        let heldTotal: MonthlyRowRead | undefined;
        let heldBudgets: unknown;
        let heldPrices: unknown;
        let heldNeverSend: unknown;
        let heldWriter: unknown;
        try {
          await source.clear();
          expect(
            (await source.route("PUT", "budgets", source.ownerKey, BUDGETS))
              .status
          ).toBe(200);
          expect(
            (
              await source.route(
                "PUT",
                "never-send",
                source.ownerKey,
                NEVER_SEND
              )
            ).status
          ).toBe(200);
          // A role the config leaves to the AI settings.
          expect(
            (
              await source.route("PUT", "roles/writer", source.ownerKey, {
                provider: "stub",
                model: "small",
              })
            ).status
          ).toBe(200);
          for (let run = 0; run < 3; run += 1) {
            expect((await source.run("describe")).code).toBeNull();
          }
          await source.seed({ personId: "person-b", costMicroUsd: 900 });
          // A task whose name is 100 characters, as Nextly counts them,
          // though JavaScript's length reads 200.
          await source.seed({ taskName: "😀".repeat(100), costMicroUsd: 3 });
          // A run of an old month, rolled into a monthly total.
          await source.seed({
            month: "2020-01",
            at: new Date("2020-01-15T00:00:00.000Z"),
            costMicroUsd: 7,
          });
          await rollUpOldUsage(
            source.ledger().db,
            new Date(),
            new Date(Date.now() + 60_000)
          );
          held = await ledgerOf(source);
          heldBudgets = await read(source, "budgets");
          heldPrices = await read(source, "prices");
          heldNeverSend = await read(source, "never-send");
          heldWriter = writerOf(await read(source, "settings"));
          expect((heldNeverSend as { fields: unknown[] }).fields).toHaveLength(
            1
          );
          expect(heldWriter).toMatchObject({
            provider: "stub",
            model: "small",
          });
          expect(held.rows).toHaveLength(5);
          expect(held.totals).toHaveLength(1);
          heldTotal = (
            await source.ledger().db.select(usageMonthlyTable).all()
          )[0];

          const kit = archiveTestKit(source.site);
          // An export to another site carries none of it.
          const exported = await kit.export({
            kind: "export",
            includePersonal: true,
          });
          // An export to another site carries the never-send list, which
          // guards the content it carries, and nothing else of these.
          expect(
            exported.parts
              .filter(
                part =>
                  part.plugin === AI_PLUGIN_NAME && LEDGER.includes(part.name)
              )
              .flatMap(part => part.rows)
              .map(row => row["key"])
          ).toEqual(["never-send"]);
          // This site's backup carries it, two rows a page.
          const backup = await kit.export({ kind: "backup" }, { limit: 2 });
          const parts = backup.parts.filter(
            part => part.plugin === AI_PLUGIN_NAME && part.kind === "table"
          );
          const usagePages = parts.filter(part => part.name === "usage");
          expect(usagePages.length).toBeGreaterThan(1);
          expect(usagePages.flatMap(part => part.rows)).toHaveLength(5);
          // As a file holds it.
          carried = JSON.parse(JSON.stringify(parts));
        } finally {
          await source.destroy();
        }

        const target = await startLedgerSite(dialect);
        try {
          await target.clear();
          expect(await target.rows()).toEqual([]);
          // None of these settings of its own: what it has comes back.
          const db = target.ledger().db;
          await db
            .delete(settings)
            .where(
              inArray(db.table(settings).key, [
                "budgets",
                "price-overrides",
                "never-send",
                "role.writer",
              ])
            );
          expect(await read(target, "budgets")).toEqual({
            site: null,
            perPerson: null,
            tasks: [],
          });
          expect(await read(target, "never-send")).toEqual({ fields: [] });
          expect(writerOf(await read(target, "settings"))).toBeNull();
          // A total of its own for the old month's group, under an id of its
          // own: the archive's replaces what it counts, rather than adding a
          // second total for the group.
          if (heldTotal === undefined) throw new Error("no total was rolled");
          await db.insert(usageMonthlyTable, {
            ...heldTotal,
            id: "00000000-0000-7000-8000-000000000001",
            runs: 99,
            tokensIn: 99,
            tokensOut: 99,
            costMicroUsd: 99,
          });
          const kit = archiveTestKit(target.site);
          const parts = carried as Parameters<typeof kit.importTables>[0];
          await kit.importTables(parts, { sameSite: true });
          // Handed again, as a run that stopped part-way hands it: no more.
          await kit.importTables(parts, { sameSite: true });
          const rebuilt = await kit.rebuild({
            runId: "restore-1",
            kind: "restore",
          });
          expect(rebuilt.failed).toEqual([]);
          expect(await ledgerOf(target)).toEqual({
            ...held,
            totals: held.totals.map(total => ({
              ...total,
              id: "00000000-0000-7000-8000-000000000001",
            })),
          });
          expect(await read(target, "budgets")).toEqual(heldBudgets);
          expect(await read(target, "prices")).toEqual(heldPrices);
          expect(await read(target, "never-send")).toEqual(heldNeverSend);
          expect(writerOf(await read(target, "settings"))).toEqual(heldWriter);
        } finally {
          await target.destroy();
        }
      },
      SLOW
    );
  }
);
