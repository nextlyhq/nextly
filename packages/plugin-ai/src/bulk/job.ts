import { z } from "zod";

import { TASK_NAMED } from "../budgets/rules";
import type { BudgetNamed } from "../pipeline/errors";

import type { RunTally } from "./ledger";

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
  /** The call that started it, so a start tells its own job from one it found. */
  startId: string;
  /** The API key it was started on, by its id; null where its starter was signed in. */
  startedOn: string | null;
  /** What that estimate priced one entry at; null where the model had no price. */
  entryCost: number | null;
};

/**
 * What went wrong with some entries, by code: how many, what they cost, and of
 * how many a model answered at a cost nobody knows.
 */
export type FailedEntries = {
  [code: string]: { entries: number; costMicroUsd: number; unpriced: number };
};

/** An entry to run again, and the code it failed by before, where it did. */
export type PutBack = { index: number; failed: string | null };

/** An entry kept aside while it isn't known whether those after it fail alike. */
export type RowEntry = {
  index: number;
  code: string;
  costMicroUsd: number;
  unpriced: number;
};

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
  /** Entries to run once every other has had its turn: those put back by a pause. */
  again: PutBack[];
  /**
   * Entries passed over since a budget ran out, for the saved answers after
   * them, and which budget that was.
   */
  held: PutBack[];
  heldFor: BudgetNamed | null;
  /** The failures alike in a row, up to the entry before this one. */
  row: RowEntry[];
  /**
   * What one entry was agreed to cost, and what it costs now where the job
   * paused to ask about that; null is a price nobody knows.
   */
  price: {
    agreed: number | null;
    asked: { entryCost: number | null } | null;
  };
  done: number;
  /** Of `done`, how many used a saved answer and cost nothing. */
  cached: number;
  failed: FailedEntries;
  /** The job's rows in the ledger when this was saved: what they were, and what they cost. */
  tally: RunTally;
  costMicroUsd: number;
};

const COUNT = z.number().int().nonnegative();

const PUT_BACK = z.object({ index: COUNT, failed: z.string().nullable() });

const JOB_INPUT = z.object({
  task: z.object(TASK_NAMED),
  target: z.object({ collection: z.string(), field: z.string() }),
  entries: z.array(z.string()),
  confirm: z.string(),
  startId: z.string(),
  startedOn: z.string().nullable(),
  entryCost: COUNT.nullable(),
});

const JOB_POSITION = z.object({
  startedAt: z.string(),
  turn: z.enum(["new", "waiting", "taken"]),
  next: COUNT,
  again: z.array(PUT_BACK),
  held: z.array(PUT_BACK),
  heldFor: z.enum(["site", "person", "task"]).nullable(),
  row: z.array(
    z.object({
      index: COUNT,
      code: z.string(),
      costMicroUsd: COUNT,
      unpriced: COUNT,
    })
  ),
  price: z.object({
    agreed: COUNT.nullable(),
    asked: z.object({ entryCost: COUNT.nullable() }).nullable(),
  }),
  done: COUNT,
  cached: COUNT,
  failed: z.record(
    z.string(),
    z.object({ entries: COUNT, costMicroUsd: COUNT, unpriced: COUNT })
  ),
  tally: z.object({ saved: COUNT, answered: COUNT, unpriced: COUNT }),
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

/** Where a job started at `now` begins, one entry agreed to cost `entryCost`. */
export function firstPosition(
  now: Date,
  entryCost: number | null = null
): JobPosition {
  return {
    startedAt: now.toISOString(),
    turn: "new",
    next: 0,
    again: [],
    held: [],
    heldFor: null,
    row: [],
    price: { agreed: entryCost, asked: null },
    done: 0,
    cached: 0,
    failed: {},
    tally: { saved: 0, answered: 0, unpriced: 0 },
    costMicroUsd: 0,
  };
}
