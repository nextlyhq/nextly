import { z } from "zod";

import { TASK_NAMED } from "../budgets/rules";

/** The kind a bulk job's run is of, as `nextly jobs` shows it. */
export const BULK_KIND = "nextlyhq-plugin-ai.bulk";

/** The most entries one job may have: their ids are kept with its run. */
export const BULK_MAX_ENTRIES = 1_000;

/** The task a job runs, by its owner and name. */
export type JobTask = { owner: string; name: string };

/** Where each result goes: a suggestion beside one field of each entry. */
export type JobTarget = { collection: string; field: string };

/**
 * What a job was started with, kept on its run and never changed: the entries
 * by id, so what is left is always known. What an entry holds is read when its
 * turn comes, as the starter. There is no input of its own for the task: a
 * suggestion made from one is shown to its person alone, and a job's results
 * wait for whoever may change the entry.
 */
export type JobInput = {
  task: JobTask;
  target: JobTarget;
  entries: string[];
  /** The estimate the starter confirmed, by its digest. */
  confirm: string;
};

/** What went wrong with some entries, by code: how many, and what they cost. */
export type FailedEntries = {
  [code: string]: { entries: number; costMicroUsd: number };
};

/** An entry the provider failed, while it isn't known whether it is an outage. */
export type OutageEntry = { index: number; code: string; costMicroUsd: number };

/** How far a job has got, saved with every entry. */
export type JobPosition = {
  /** When it was started (ISO 8601): its place in its task's queue. */
  startedAt: string;
  /**
   * Whether it has its task's turn: `new` before its first step, `waiting`
   * behind another job, `taken` once it may work.
   */
  turn: "new" | "waiting" | "taken";
  /** The first entry not begun, by its place in the job's list. */
  next: number;
  /** Entries to run again before it: those an outage took. */
  again: number[];
  /** The provider's failures in a row, up to the entry before this one. */
  outage: OutageEntry[];
  done: number;
  /** Of `done`, how many used a saved answer and cost nothing. */
  cached: number;
  failed: FailedEntries;
  /** The job's rows in the ledger when this was saved, and what they cost. */
  runs: number;
  costMicroUsd: number;
};

const COUNT = z.number().int().nonnegative();

const JOB_INPUT = z.object({
  task: z.object(TASK_NAMED),
  target: z.object({ collection: z.string(), field: z.string() }),
  entries: z.array(z.string()),
  confirm: z.string(),
});

const JOB_POSITION = z.object({
  startedAt: z.string(),
  turn: z.enum(["new", "waiting", "taken"]),
  next: COUNT,
  again: z.array(COUNT),
  outage: z.array(
    z.object({ index: COUNT, code: z.string(), costMicroUsd: COUNT })
  ),
  done: COUNT,
  cached: COUNT,
  failed: z.record(
    z.string(),
    z.object({ entries: COUNT, costMicroUsd: COUNT })
  ),
  runs: COUNT,
  costMicroUsd: COUNT,
});

/** A run's stored input as a job's, or null where it isn't one. */
export function jobInputOf(stored: unknown): JobInput | null {
  return JOB_INPUT.safeParse(stored).data ?? null;
}

/** A run's stored position as a job's, or null where it isn't one. */
export function jobPositionOf(stored: unknown): JobPosition | null {
  return JOB_POSITION.safeParse(stored).data ?? null;
}

/** Where a job started at `now` begins. */
export function firstPosition(now: Date): JobPosition {
  return {
    startedAt: now.toISOString(),
    turn: "new",
    next: 0,
    again: [],
    outage: [],
    done: 0,
    cached: 0,
    failed: {},
    runs: 0,
    costMicroUsd: 0,
  };
}
