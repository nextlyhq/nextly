import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, eq, gt, gte } from "@nextlyhq/plugin-sdk/db";

import { monthOf } from "../ledger/month";
import { oldestKeptMonth } from "../ledger/rollup";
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

/**
 * Whether what a job spent can still be told of it at `now`: the ledger's rows
 * of its first entries aren't rolled up yet into the monthly totals, which name
 * no job. The one rule, for the package's resume and for the job's own steps.
 */
export const stillCounted = (
  { startedAt }: Pick<JobOfLedger, "startedAt">,
  now: Date
): boolean => monthOf(new Date(startedAt)) >= oldestKeptMonth(now);

/** The job's rows, found by time first: that is what the ledger is indexed by. */
function rowsOf(db: Db, { id, startedAt }: JobOfLedger) {
  const table = db.table(usageTable);
  const since = new Date(new Date(startedAt).getTime() - CLOCK_SLACK_MS);
  return allOf(gte(table.at, since), eq(table.jobId, id));
}

/** Whether the run `runId` is one of the job `jobId`'s. */
export async function isRunOfJob(
  db: Db,
  runId: string,
  jobId: string
): Promise<boolean> {
  const table = db.table(usageTable);
  return (
    (await db
      .select(usageTable)
      .where(allOf(eq(table.id, runId), eq(table.jobId, jobId)))
      .count()) > 0
  );
}

/**
 * Every run of the job the ledger holds, by id. An id begins with the clock of
 * the server that made it, and two servers' clocks differ, so a row's place
 * among the others says nothing of when it was made. The one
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

/** Whether a model answered in the run `row`. */
const modelAnswered = (row: LedgerRowRead): boolean =>
  wholeNumber(row.tokensIn) + wholeNumber(row.tokensOut) > 0;

/**
 * How many of a job's runs were each of what an entry's end is told by. None
 * of them changes once its row is written, so a number that rose since a job
 * was saved says that a run made since is one, wherever its row stands among
 * the others.
 */
export type RunTally = {
  /** Answered from a saved answer. */
  saved: number;
  /** Answered by a model, whatever came of the answer. */
  answered: number;
  /** Of those, at a cost nobody knows: the model has no price. */
  unpriced: number;
};

/** The {@link RunTally} of `rows`. */
export function tallyOf(rows: readonly LedgerRowRead[]): RunTally {
  const answered = rows.filter(modelAnswered);
  return {
    saved: rows.filter(row => row.result === "cached").length,
    answered: answered.length,
    unpriced: answered.filter(row => row.costMicroUsd === null).length,
  };
}

/** What `rows` cost, in micro-dollars; a run whose model has no price counts as nothing. */
export function costOf(rows: readonly LedgerRowRead[]): number {
  return rows.reduce((sum, row) => sum + wholeNumber(row.costMicroUsd), 0);
}
