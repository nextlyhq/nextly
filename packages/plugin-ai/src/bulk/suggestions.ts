/**
 * What a job asks of the suggestions its entries' runs keep. The one file of
 * this folder that reaches the suggestions' own code: a run keeps its
 * suggestion itself, and a job only asks which are there. Reads alone, each on
 * its own, so none holds a transaction while a model is asked.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { eq, inArray, isNull } from "@nextlyhq/plugin-sdk/db";

import { allOf } from "../ledger/totals";
import { suggestions } from "../schema/tables";
import { contentHashOf } from "../suggestions/hash";
import { waitingFor } from "../suggestions/store";

import type { JobTarget } from "./job";
import { isRunOfJob } from "./ledger";

type Db = PluginContext["db"];

/** A run, by its id in the ledger. */
interface LedgerRun {
  readonly id: string;
}

/** Run ids asked about at a time, well inside every database's most parameters. */
const IDS = 500;

/**
 * Whether the job `jobId` left the suggestion that waits beside the entry's
 * field. The suggestion names its entry and its job, both in its one write, so
 * a step cut off right after it is found by it alone: the run's row in the
 * ledger comes later. One that names no job, kept before suggestions did, is
 * told by its run's row.
 */
export async function keptBy(
  db: Db,
  jobId: string,
  { collection, field }: JobTarget,
  entryId: string
): Promise<boolean> {
  const waiting = await waitingFor(db, { collection, entryId });
  const kept = waiting.find(each => each.field === field);
  if (kept === undefined) return false;
  if (kept.jobId !== null) return kept.jobId === jobId;
  return kept.runId !== null && isRunOfJob(db, kept.runId, jobId);
}

/**
 * How many suggestions the job `jobId` made wait for a person now, those made
 * from a saved answer too: one decided on, or replaced by a newer, isn't
 * counted. Those that name no job are found by the job's `runs`.
 */
export async function waitingOf(
  db: Db,
  jobId: string,
  runs: readonly LedgerRun[]
): Promise<number> {
  const table = db.table(suggestions);
  let waiting = await db
    .select(suggestions)
    .where(eq(table.jobId, jobId))
    .count();
  for (let from = 0; from < runs.length; from += IDS) {
    const ids = runs.slice(from, from + IDS).map(run => run.id);
    waiting += await db
      .select(suggestions)
      .where(allOf(inArray(table.runId, ids), isNull(table.jobId)))
      .count();
  }
  return waiting;
}

/** A value's digest: the same for the same value, however its keys are ordered. */
export function digestOf(value: unknown): string {
  return contentHashOf(value);
}
