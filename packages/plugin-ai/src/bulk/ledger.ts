import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, eq, gt, gte } from "@nextlyhq/plugin-sdk/db";

import { usageTable } from "../ledger/tables";
import {
  allOf,
  pageIsFull,
  wholeNumber,
  type LedgerRowRead,
} from "../ledger/totals";

type Db = PluginContext["db"];

const PAGE = 1_000;
/** How far one server's clock may be behind another's and its rows still be read. */
const CLOCK_SLACK_MS = 60 * 60 * 1000;

/** Which job's rows are asked for: its run's id, and when it was started. */
export interface JobOfLedger {
  readonly id: string;
  readonly startedAt: string;
}

/** The job's rows, found by time first: that is what the ledger is indexed by. */
function rowsOf(db: Db, { id, startedAt }: JobOfLedger) {
  const table = db.table(usageTable);
  const since = new Date(new Date(startedAt).getTime() - CLOCK_SLACK_MS);
  return allOf(gte(table.at, since), eq(table.jobId, id));
}

/** How many runs of the job the ledger holds. */
export function jobRunCount(db: Db, job: JobOfLedger): Promise<number> {
  return db.select(usageTable).where(rowsOf(db, job)).count();
}

/**
 * Every run of the job the ledger holds, in the order they were made. The one
 * answer to what a job spent: read from the ledger each time, never added up
 * beside it, so a run whose step was lost is in it.
 */
export async function jobRuns(
  db: Db,
  job: JobOfLedger
): Promise<LedgerRowRead[]> {
  const table = db.table(usageTable);
  const rows: LedgerRowRead[] = [];
  for (;;) {
    const last = rows.at(-1)?.id;
    const where = rowsOf(db, job);
    const page = await db
      .select(usageTable)
      .where(last === undefined ? where : allOf(where, gt(table.id, last)))
      .orderBy(asc(table.id))
      .limit(PAGE)
      .all();
    rows.push(...page);
    if (!pageIsFull(page)) return rows;
  }
}

/** What `rows` cost, in micro-dollars; a run whose model has no price counts as nothing. */
export function costOf(rows: readonly LedgerRowRead[]): number {
  return rows.reduce((sum, row) => sum + wholeNumber(row.costMicroUsd), 0);
}

/** Whether a model answered in any of `rows`. */
export function modelAnswered(rows: readonly LedgerRowRead[]): boolean {
  return rows.some(
    row => wholeNumber(row.tokensIn) + wholeNumber(row.tokensOut) > 0
  );
}

/** Whether a model answered at a cost nobody knows: it has no price. */
export function hasUnpriced(rows: readonly LedgerRowRead[]): boolean {
  return modelAnswered(rows.filter(row => row.costMicroUsd === null));
}
