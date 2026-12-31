/**
 * What a job asks of the suggestions its entries' runs keep. The one file of
 * this folder that reaches the suggestions' own code: a run keeps its
 * suggestion itself, and a job only asks which are there. Reads alone, each on
 * its own, so none holds a transaction while a model is asked.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { inArray } from "@nextlyhq/plugin-sdk/db";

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
 * Whether a run of the job `jobId` left the suggestion that waits beside the
 * entry's field. The suggestion names its entry and its run, so neither the
 * order of the job's runs nor how many were counted is asked.
 */
export async function keptBy(
  db: Db,
  jobId: string,
  { collection, field }: JobTarget,
  entryId: string
): Promise<boolean> {
  const waiting = await waitingFor(db, { collection, entryId });
  const runId = waiting.find(each => each.field === field)?.runId ?? null;
  return runId !== null && (await isRunOfJob(db, runId, jobId));
}

/**
 * How many suggestions `runs` made wait for a person now, those made from a
 * saved answer too: one decided on, or replaced by a newer, isn't counted.
 */
export async function waitingOf(
  db: Db,
  runs: readonly LedgerRun[]
): Promise<number> {
  const table = db.table(suggestions);
  let waiting = 0;
  for (let from = 0; from < runs.length; from += IDS) {
    const ids = runs.slice(from, from + IDS).map(run => run.id);
    waiting += await db
      .select(suggestions)
      .where(inArray(table.runId, ids))
      .count();
  }
  return waiting;
}

/** A value's digest: the same for the same value, however its keys are ordered. */
export function digestOf(value: unknown): string {
  return contentHashOf(value);
}
