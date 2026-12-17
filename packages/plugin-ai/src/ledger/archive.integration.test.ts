/**
 * The ledger in a backup, on each dialect: its rows and monthly totals
 * carried, a page at a time, in this site's own backup and never in an
 * export to another site; restored into a database that holds no ledger,
 * twice over to no other effect; and the spend counters made again from
 * what was restored when core ends the restore.
 */
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { AI_PLUGIN_NAME } from "../name";

import { startLedgerSite, type LedgerTestSite } from "./__tests__/site";
import { rollUpOldUsage } from "./rollup";
import { spendTable, usageMonthlyTable } from "./tables";
import { wholeNumber } from "./totals";

const SLOW = 300_000;
const LEDGER = ["usage", "usage_monthly"];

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
      "restores the ledger and its monthly totals into a database that holds none, and makes the counters again from them",
      async () => {
        const source = await startLedgerSite(dialect);
        let carried: unknown;
        let held: Awaited<ReturnType<typeof ledgerOf>>;
        try {
          await source.clear();
          for (let run = 0; run < 3; run += 1) {
            expect((await source.run("describe")).code).toBeNull();
          }
          await source.seed({ personId: "person-b", costMicroUsd: 900 });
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
          expect(held.rows).toHaveLength(4);
          expect(held.totals).toHaveLength(1);

          const kit = archiveTestKit(source.site);
          // An export to another site carries none of it.
          const exported = await kit.export({
            kind: "export",
            includePersonal: true,
          });
          expect(
            exported.parts
              .filter(
                part =>
                  part.plugin === AI_PLUGIN_NAME && LEDGER.includes(part.name)
              )
              .flatMap(part => part.rows)
          ).toEqual([]);
          // This site's backup carries it, two rows a page.
          const backup = await kit.export({ kind: "backup" }, { limit: 2 });
          const parts = backup.parts.filter(
            part => part.plugin === AI_PLUGIN_NAME && part.kind === "table"
          );
          const usagePages = parts.filter(part => part.name === "usage");
          expect(usagePages.length).toBeGreaterThan(1);
          expect(usagePages.flatMap(part => part.rows)).toHaveLength(4);
          // As a file holds it.
          carried = JSON.parse(JSON.stringify(parts));
        } finally {
          await source.destroy();
        }

        const target = await startLedgerSite(dialect);
        try {
          await target.clear();
          expect(await target.rows()).toEqual([]);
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
          expect(await ledgerOf(target)).toEqual(held);
        } finally {
          await target.destroy();
        }
      },
      SLOW
    );
  }
);
