/**
 * `nextly jobs list|get|cancel|resume`: the only commands that read and steer background runs,
 * all on the one run record the data platform keeps (`DataRuns`). Every long operation's run, and
 * every other long run (backups, imports, `data copy`, bulk AI jobs), is a row there; nothing here
 * keeps a run of its own.
 *
 * Who may read or steer a run is decided at the run path's access step (`background-run`): a
 * person who holds `manage-background-jobs` follows every run, and anyone else the runs of the
 * long operations whose permission they hold. A run they may not follow reads as one that does not
 * exist. So an agent that started a long tool can follow it, with no owner kept on the run.
 *
 * - `jobs list`: runs, newest first, as `{ items, meta }` with a cursor (`--limit`, `--after`,
 *   `--all`), only of the kinds the person may follow.
 * - `jobs get`: one run's state, progress and counts so far and, once done, its result in the long
 *   operation's own output shape. A run of a plugin's own kind leaves its result and the names of
 *   its counts out on every door but the person's machine, unless the kind lets them read it.
 * - `jobs cancel`: asks the run to stop at its next safe point (at once where no step is under
 *   way) and reports what it had done. What it did is kept.
 * - `jobs resume`: restarts a paused or stopped run where it left off. On the person's machine the
 *   command line then drives it there, so a run nothing else runs still finishes.
 *
 * @module operations/core/jobs
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import { progressLine } from "../../../cli/render/wait";
import type { DataRunView } from "../../../domains/data/runs/data-runs";
import { NextlyError } from "../../../errors/nextly-error";
import { DATA_RUN_STATES } from "../../../schemas/data-runs/types";
import {
  defineOperation,
  type Door,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";
import { jobOf, type OperationJob } from "../../long/job";
import { resumeRun } from "../../long/resume";
import type { OperationRunsContext } from "../../long/runs";
import { LIST_PAGE_META } from "../list-page";

/** Why these operations are judged on the run they read or steer. */
const BACKGROUND_RUN = {
  kind: "background-run",
  reason:
    "A person follows a run started by an operation whose permission they hold, or any run with manage-background-jobs.",
} as const;

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** A run's ID, as the record makes them. */
const RUN_ID = z.string().min(1).max(200);

/** A job's fields, each as `--fields` may name it. */
const JOB_FIELDS = [
  "id",
  "operation",
  "state",
  "stage",
  "counts",
  "progress",
  "cancelRequested",
  "runnerStopped",
  "noRunner",
  "startedBy",
  "createdAt",
  "startedAt",
  "endedAt",
  "updatedAt",
  "result",
  "failure",
] as const;

type JobField = (typeof JOB_FIELDS)[number];

/** A background run, as `jobs get`, `jobs cancel` and `jobs resume` answer it, each at version 1. */
const JOB = z.object({
  id: z.string(),
  operation: z.string(),
  state: z.enum(DATA_RUN_STATES),
  stage: z.string().nullable(),
  counts: z
    .array(
      z.object({
        name: z.string(),
        done: z.number(),
        total: z.number().nullable(),
      })
    )
    .readonly(),
  progress: z
    .object({
      stage: z.string().optional(),
      done: z.number().optional(),
      total: z.number().optional(),
    })
    .optional(),
  cancelRequested: z.boolean(),
  runnerStopped: z.boolean(),
  noRunner: z
    .object({ level: z.enum(["late", "not-running"]), docs: z.string() })
    .nullable(),
  startedBy: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  updatedAt: z.string(),
  /** Once done: the long operation's own output. */
  result: z.unknown().optional(),
  failure: z.object({ code: z.string(), message: z.string() }).optional(),
});

/** Only these fields of each job, where `--fields` names some. */
const FIELDS = z.array(z.enum(JOB_FIELDS)).min(1).optional();

/** The most runs one page lists, and how many it lists unless told. */
const PAGE_MOST = 100;
const PAGE_DEFAULT = 20;

/** The most runs `--all` lists, following the cursor: past it, the next page's cursor is given. */
const JOBS_LIST_ALL_MOST = 1_000;

/** Where a page of runs ended, as `--after` takes it: the last run's queue time and ID. */
const CURSOR = z.object({ q: z.string().datetime(), i: RUN_ID });

function cursorOf(run: Pick<DataRunView, "queuedAt" | "id">): string {
  return Buffer.from(
    JSON.stringify({ q: run.queuedAt.toISOString(), i: run.id })
  ).toString("base64url");
}

/** The run a cursor names the end of, or undefined where it is not one this list gave. */
function cursorRead(
  cursor: string
): { queuedAt: Date; id: string } | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success
      ? { queuedAt: new Date(parsed.data.q), id: parsed.data.i }
      : undefined;
  } catch {
    return undefined;
  }
}

const LIST_INPUT = z
  .object({
    /** Only runs in this state. */
    state: z.enum(DATA_RUN_STATES).optional(),
    /** Only runs this long operation started, by its ID. */
    operation: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(PAGE_MOST).optional(),
    after: z
      .string()
      .refine(cursor => cursorRead(cursor) !== undefined, {
        message: "is not a cursor `nextly jobs list` gave",
      })
      .optional(),
    all: z.boolean().optional(),
    fields: FIELDS,
  })
  .strict();

const LIST_OUTPUT = z.object({
  items: z.array(JOB.omit({ result: true }).partial()),
  meta: LIST_PAGE_META,
});

const ONE_INPUT = z.object({ id: RUN_ID, fields: FIELDS }).strict();
const STEER_INPUT = z.object({ id: RUN_ID }).strict();

/** The runs this door keeps, as the run path hands them to these operations alone. */
function runsOf(context: OperationContext): OperationRunsContext {
  if (context.runs === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "jobs-operation-without-runs", door: context.door },
    });
  }
  return context.runs;
}

/** `job` with only `fields`, where some are named. */
function picked(
  job: Partial<OperationJob>,
  fields: readonly JobField[] | undefined
): Partial<OperationJob> {
  if (fields === undefined) return job;
  return Object.fromEntries(
    Object.entries(job).filter(([key]) =>
      (fields as readonly string[]).includes(key)
    )
  ) as Partial<OperationJob>;
}

/** A job as a list shows it: everything but its result, which only `jobs get` hands over. */
function listed(job: OperationJob): Partial<OperationJob> {
  return Object.fromEntries(
    Object.entries(job).filter(([key]) => key !== "result")
  ) as Partial<OperationJob>;
}

/** `run` as `door` reports it to the person asking. */
async function toldOf(
  runs: OperationRunsContext,
  run: DataRunView,
  door: Door
): Promise<OperationJob> {
  const long = runs.longOperation(run.kind);
  return jobOf(run, long, door, await mayReadWhole(runs, run, long));
}

/** Whether the person may read what `run` made: a long operation's run is told by its operation. */
async function mayReadWhole(
  runs: OperationRunsContext,
  run: DataRunView,
  long: ReturnType<OperationRunsContext["longOperation"]>
): Promise<boolean> {
  return long !== undefined || runs.mayRead(run);
}

/** The run with this ID as the doors report it, or the answer that none is to be found. */
async function jobById(
  runs: OperationRunsContext,
  id: string,
  door: Door
): Promise<OperationJob> {
  const run = await runs.record.get(id);
  if (run === null) throw NextlyError.notFound({ logContext: { runId: id } });
  return toldOf(runs, run, door);
}

/** The lines `jobs get`, `cancel` and `resume` print for one run. */
function jobLines(job: Partial<OperationJob>): string[] {
  if (job.id === undefined || job.state === undefined) {
    return JSON.stringify(job, null, 2).split("\n");
  }
  const lines = [
    `Run ${job.id} · ${job.operation ?? "unknown"} · ${job.state.replaceAll("_", " ")}`,
  ];
  if (job.counts !== undefined) {
    lines.push(
      `  ${progressLine({
        stage: job.stage ?? null,
        state: job.state,
        counts: Object.fromEntries(
          job.counts.map(count => [
            count.name,
            { done: count.done, total: count.total },
          ])
        ),
      })}`
    );
  }
  if (job.cancelRequested === true) {
    lines.push("  Asked to stop: it stops at the end of its current step.");
  }
  if (job.noRunner !== undefined && job.noRunner !== null) {
    lines.push(
      `  No runner is picking it up: the site's scheduled work is ${job.noRunner.level}. ${job.noRunner.docs}`
    );
  }
  if (job.failure !== undefined) {
    lines.push(
      `  Failed: ${job.failure.message}`,
      `  Resume it from where it stopped: nextly jobs resume ${job.id}`
    );
  }
  if (job.state === "done" && job.result !== undefined) {
    lines.push(
      "  Result:",
      ...JSON.stringify(job.result, null, 2)
        .split("\n")
        .map(line => `    ${line}`)
    );
  }
  return lines;
}

/** A run as a cancel or resume plan reads it: what the plan's fingerprint is taken over. */
function planTarget(run: DataRunView): Record<string, unknown> {
  return {
    id: run.id,
    kind: run.kind,
    state: run.state,
    step: run.step,
    cancelRequested: run.cancelRequestedAt !== null,
    runnerStopped: run.runnerStopped,
  };
}

/** The run a plan is about, read, or the answer that none is to be found. */
async function runFor(context: OperationContext, id: string) {
  const run = await runsOf(context).record.get(id);
  if (run === null) throw NextlyError.notFound({ logContext: { runId: id } });
  return run;
}

const jobsListOperation = defineOperation({
  id: "jobs.list",
  version: 1,
  command: ["jobs", "list"],
  aliases: [],
  summary: "List background runs, newest first",
  description:
    "Lists the background runs you may follow (backups, imports, data copies, bulk AI jobs and every other long operation's run), newest first, each with its state and progress so far. Only the runs of operations whose permission you hold are listed, unless you hold manage-background-jobs. Pages with limit and after; reads only. Call jobs.get with a run's id for its result.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  // On the person's own machine a failed run is listed with its step's own message, which can
  // quote a value the step was given.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: BACKGROUND_RUN,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The newest runs", input: {} },
    { summary: "Runs still under way", input: { state: "running" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const runs = runsOf(context);
    const limit =
      input.all === true ? JOBS_LIST_ALL_MOST : (input.limit ?? PAGE_DEFAULT);
    const after =
      input.after === undefined ? undefined : cursorRead(input.after);
    const kinds =
      runs.follows === "all"
        ? undefined
        : input.operation === undefined
          ? runs.follows
          : runs.follows.filter(kind => kind === input.operation);
    // One more than the page holds, to know whether a next page exists without counting.
    const found = await runs.record.list({
      limit: limit + 1,
      ...(input.state === undefined ? {} : { states: [input.state] }),
      ...(kinds === undefined
        ? input.operation === undefined
          ? {}
          : { kind: input.operation }
        : { kinds }),
      ...(after === undefined ? {} : { after }),
    });
    const page = found.slice(0, limit);
    const items = await Promise.all(
      page.map(async run => {
        const whole = await mayReadWhole(
          runs,
          run,
          runs.longOperation(run.kind)
        );
        // Named no operation: a list leaves the result out, so there is none to read into shape.
        return picked(
          listed(await jobOf(run, undefined, context.door, whole)),
          input.fields
        );
      })
    );
    const last = page.at(-1);
    return {
      items,
      meta: {
        limit,
        next:
          found.length > limit && last !== undefined ? cursorOf(last) : null,
        total: null,
        truncated: false,
      },
    };
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No runs."]
      : listText({
          items: result.items,
          columns: ["id", "operation", "state", "stage", "createdAt"],
          page: result.meta,
          command: style.again,
          color: style.color,
        }),
});

const jobsGetOperation = defineOperation({
  id: "jobs.get",
  version: 1,
  command: ["jobs", "get"],
  // The run's ID is the word after the command: `nextly jobs get <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Show a background run's state, progress and result",
  description:
    "Reads one background run by its id: its state (queued, running, waiting_for_approval, paused, failed, cancelled, done), its stage and counts so far and, once done, its result in the output shape of the long operation that started it. A plugin's own kind of run says who may read its result and the names of what it counts; anyone else gets its state and progress without them. Reads only; call it again to follow a run, never the long operation, which starts another.",
  input: ONE_INPUT,
  output: JOB.partial(),
  level: "read",
  // A finished run's result is what its operation answered.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: BACKGROUND_RUN,
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "Where a run has got to",
      input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) =>
    picked(
      await jobById(runsOf(context), input.id, context.door),
      input.fields
    ),
  text: job => jobLines(job),
});

const jobsCancelOperation = defineOperation({
  id: "jobs.cancel",
  version: 1,
  command: ["jobs", "cancel"],
  // The run's ID is the word after the command: `nextly jobs cancel <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Ask a background run to stop, keeping what it did",
  description:
    "Asks a background run to stop at its next safe point: at once where no step is under way (queued, paused, waiting for approval, or its runner stopped), otherwise at the end of its current step. What it already did is kept, and what its writes held back (webhooks, cache updates) is released for that much. A cancelled run never goes on. Answers the run as it stands, with its counts so far.",
  input: STEER_INPUT,
  output: JOB,
  level: "change",
  // Ending the run releases what its writes held back, which can send its webhooks.
  effects: { ...READS, outside: true },
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: BACKGROUND_RUN,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Stop a run",
      input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const run = await runFor(context, input.id);
    // The record's own answer, the one its cancel acts on.
    const atOnce = run.cancelsAtOnce;
    return {
      steps: [
        atOnce
          ? `Cancel run ${run.id} (${run.kind}) now: no step is under way. What it has done is kept.`
          : `Ask run ${run.id} (${run.kind}) to stop at the end of its current step. What it has done is kept.`,
      ],
      triggers: [],
      target: planTarget(run),
    };
  },
  run: async (context, input) => {
    const runs = runsOf(context);
    return toldOf(runs, await runs.record.cancel(input.id), context.door);
  },
  text: job => jobLines(job),
});

const jobsResumeOperation = defineOperation({
  id: "jobs.resume",
  version: 1,
  command: ["jobs", "resume"],
  // The run's ID is the word after the command: `nextly jobs resume <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Restart a paused or stopped background run where it left off",
  description:
    "Restarts a paused or failed background run, or one whose runner stopped part-way, from where it stopped: nothing it did is done again. On the person's machine the command line then runs it there until it ends. A run waiting for a person's approval goes on once approved, not by this. Answers the run as it stands.",
  input: STEER_INPUT,
  output: JOB,
  level: "change",
  effects: READS,
  doors: ["local", "site"],
  // Kept for a person: an agent follows and stops the runs its tools started, and never starts
  // one going again, on any door.
  personOnly: true,
  permission: BACKGROUND_RUN,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Go on with a stopped run",
      input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const run = await runFor(context, input.id);
    return {
      steps: [
        `Resume run ${run.id} (${run.kind}) from step ${run.step}, which is ${run.state.replaceAll("_", " ")}. Nothing it did is done again.`,
      ],
      triggers: [],
      target: planTarget(run),
    };
  },
  run: async (context, input) => {
    const runs = runsOf(context);
    // As its plan was told: a run that went on and paused anew may ask something else now.
    const step = context.plan?.target["step"];
    const run = await resumeRun(
      runs.record,
      input.id,
      context.door,
      typeof step === "number" ? { step } : {}
    );
    return toldOf(runs, run, context.door);
  },
  text: job => jobLines(job),
});

/** The operations that read and steer background runs, by ID. */
export const JOBS_OPERATION_IDS = Object.freeze({
  list: jobsListOperation.id,
  get: jobsGetOperation.id,
  cancel: jobsCancelOperation.id,
  resume: jobsResumeOperation.id,
});

export const JOBS_OPERATIONS: readonly OperationDefinition[] = [
  jobsListOperation,
  jobsGetOperation,
  jobsCancelOperation,
  jobsResumeOperation,
];
