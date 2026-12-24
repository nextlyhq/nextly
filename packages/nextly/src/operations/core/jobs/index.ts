/**
 * `nextly jobs list|get|run|retry|cancel|resume`: the only commands that read and steer background
 * work. Long runs are all on the one run record the data platform keeps (`DataRuns`): every long
 * operation's run, and every other long run (backups, imports, `data copy`, bulk AI jobs), is a row
 * there; nothing here keeps a run of its own. Beside them, the site's job queue (`./queue`), which
 * hooks, plugins and sweeps fill: each item says which it is, `kind: "run"` or `kind: "job"`.
 *
 * Who may read or steer a run is decided at the run path's access step (`background-run`): a
 * person who holds `manage-background-jobs` follows every run, and anyone else the runs of the
 * long operations whose permission they hold. A run they may not follow reads as one that does not
 * exist. So an agent that started a long tool can follow it, with no owner kept on the run.
 *
 * The queue is the site's whole background work, so only a person who holds
 * `manage-background-jobs` (who follows every run) reads or steers a queued job; to anyone else a
 * queued job reads as one that does not exist.
 *
 * - `jobs list`: runs and queued jobs, newest first, as `{ items, meta }` with one cursor over both
 *   (`--limit`, `--after`, `--all`), runs only of the kinds the person may follow.
 * - `jobs get`: one run's state, progress and counts so far and, once done, its result in the long
 *   operation's own output shape; or one queued job's status and attempts.
 * - `jobs cancel`: asks the run to stop at its next safe point (at once where no step is under
 *   way) and reports what it had done. What it did is kept. A queued job that has not finished is
 *   cancelled by the queue's own rule: a waiting one never runs, a running one is not tried again.
 * - `jobs retry`: queues a failed job again, the same job with a fresh set of attempts. A long run
 *   is resumed, not retried.
 * - `jobs run`: runs one pass of the queue now, as the site's scheduled trigger does.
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
import { JOB_DISPLAY_STATUSES } from "../../../domains/jobs/job-display-status";
import type { JobRow } from "../../../domains/jobs/jobs-repository";
import { NextlyError } from "../../../errors/nextly-error";
import { DATA_RUN_STATES } from "../../../schemas/data-runs/types";
import {
  defineOperation,
  type Door,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
  type OperationPlanDraft,
} from "../../definition";
import { jobOf, type OperationJob } from "../../long/job";
import { resumeRun } from "../../long/resume";
import type { OperationRunsContext } from "../../long/runs";
import { MANAGE_BACKGROUND_JOBS } from "../../run/access";
import { LIST_PAGE_META } from "../list-page";

import {
  cancelQueuedJob,
  personOf,
  queuedJobRow,
  queuedJobOf,
  queuedJobsPage,
  retryQueuedJob,
  runQueuePass,
  siteQueue,
  QUEUED_JOB_STATES,
  type ListedQueuedJob,
  type QueuedJob,
  type QueuePosition,
  type SiteQueue,
} from "./queue";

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
  "kind",
  "id",
  "operation",
  "task",
  "status",
  "attempts",
  "lastError",
  "runAt",
  "nextAttemptAt",
  "sweep",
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

/** A long run, as `jobs get`, `jobs cancel` and `jobs resume` answer it. */
const JOB = z.object({
  kind: z.literal("run"),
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

/** The states `--state` takes: a long run's, and a queued job's `retrying` and `stuck`. */
const LISTED_STATES = [...DATA_RUN_STATES, "retrying", "stuck"] as const;

/** A queued job, as `jobs get`, `jobs cancel` and `jobs retry` answer it. */
const QUEUED_JOB = z.object({
  kind: z.literal("job"),
  id: z.string(),
  task: z.string(),
  state: z.enum(QUEUED_JOB_STATES),
  status: z.enum(JOB_DISPLAY_STATUSES),
  attempts: z.number(),
  lastError: z.string().nullable(),
  runAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  sweep: z.boolean(),
  cancelRequested: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** Either: what the item's `kind` says. */
const ANY_JOB = z.union([JOB, QUEUED_JOB]);

/** A long run as the doors report it, said to be one. */
type RunJob = OperationJob & { readonly kind: "run" };

/** A long run or a queued job. */
type AnyJob = RunJob | QueuedJob;

/** Only these fields of each job, where `--fields` names some. */
const FIELDS = z.array(z.enum(JOB_FIELDS)).min(1).optional();

/** The most runs one page lists, and how many it lists unless told. */
const PAGE_MOST = 100;
const PAGE_DEFAULT = 20;

/** The most runs `--all` lists, following the cursor: past it, the next page's cursor is given. */
const JOBS_LIST_ALL_MOST = 1_000;

/**
 * Where a page ended, as `--after` takes it: the last item's queue time (a run's `queuedAt`, a
 * queued job's `createdAt`) and ID. One cursor over both, since both are listed in that order.
 */
const CURSOR = z.object({ q: z.string().datetime(), i: RUN_ID });

function cursorOf(position: QueuePosition): string {
  return Buffer.from(
    JSON.stringify({ q: position.at.toISOString(), i: position.id })
  ).toString("base64url");
}

/** Whether `a` comes before `b` in a list ordered newest first: later, then the greater ID. */
function newerFirst(a: QueuePosition, b: QueuePosition): number {
  const byTime = b.at.getTime() - a.at.getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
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
    /** Only runs and queued jobs in this state. */
    state: z.enum(LISTED_STATES).optional(),
    /** Only long runs (`run`) or only queued jobs (`job`). */
    kind: z.enum(["run", "job"]).optional(),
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
  items: z.array(
    z.union([JOB.omit({ result: true }).partial(), QUEUED_JOB.partial()])
  ),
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
  job: Partial<AnyJob>,
  fields: readonly JobField[] | undefined
): Partial<AnyJob> {
  if (fields === undefined) return job;
  return Object.fromEntries(
    Object.entries(job).filter(([key]) =>
      (fields as readonly string[]).includes(key)
    )
  ) as Partial<AnyJob>;
}

/** A job as a list shows it: everything but its result, which only `jobs get` hands over. */
function listed(job: AnyJob): Partial<AnyJob> {
  return Object.fromEntries(
    Object.entries(job).filter(([key]) => key !== "result")
  ) as Partial<AnyJob>;
}

/** `run` as the doors report it, said to be a long run. */
async function runJobOf(
  run: DataRunView,
  runs: OperationRunsContext,
  door: Door
): Promise<RunJob> {
  return {
    kind: "run",
    ...(await jobOf(run, runs.longOperation(run.kind), door)),
  };
}

/**
 * The queue, for a person who follows every run, who alone may read queued jobs; undefined for
 * anyone else, to whom a queued job reads as one that does not exist.
 */
function queueFor(runs: OperationRunsContext): SiteQueue | undefined {
  return runs.follows === "all" ? siteQueue() : undefined;
}

/**
 * The run or queued job with this ID as the doors report it, or the answer that none is to be
 * found. The run record is asked first: a long run's passes are never answered as queued jobs.
 */
async function jobById(
  runs: OperationRunsContext,
  id: string,
  door: Door
): Promise<AnyJob> {
  const run = await runs.record.get(id);
  if (run !== null) return runJobOf(run, runs, door);
  const queue = queueFor(runs);
  const row = queue === undefined ? null : await queuedJobRow(queue, id);
  if (queue === undefined || row === null) {
    throw NextlyError.notFound({ logContext: { runId: id } });
  }
  return queuedJobOf(row, new Date(), queue.registry);
}

/**
 * Every field `queuedJobLines` reads. Its parameter is typed by this list, so the formatter can
 * read no field the list leaves out, and `hasQueuedJobLineFields` asks for each of them: a job
 * projected by `--fields` to fewer prints as JSON rather than as lines with gaps.
 */
const QUEUED_JOB_LINE_FIELDS = [
  "id",
  "task",
  "status",
  "attempts",
  "nextAttemptAt",
  "cancelRequested",
  "lastError",
] as const satisfies readonly (keyof QueuedJob)[];

type QueuedJobLineFields = Pick<
  QueuedJob,
  (typeof QUEUED_JOB_LINE_FIELDS)[number]
>;

/** The lines `jobs get`, `cancel` and `retry` print for one queued job. */
function queuedJobLines(job: QueuedJobLineFields): string[] {
  const lines = [
    `Job ${job.id} · ${job.task} · ${job.status}`,
    `  Attempts: ${job.attempts}${job.nextAttemptAt === null ? "" : `, next at ${job.nextAttemptAt}`}`,
  ];
  if (job.cancelRequested && job.status === "running") {
    lines.push(
      "  Asked to stop: its current attempt finishes, and it is not tried again."
    );
  }
  if (job.lastError !== null) lines.push(`  Last error: ${job.lastError}`);
  if (job.status === "failed") {
    lines.push(`  Queue it again: nextly jobs retry ${job.id}`);
  }
  // A Stuck job is still queued, on a slow schedule: retry tries it on the next pass instead.
  if (job.status === "stuck") {
    lines.push(`  Try it on the next pass: nextly jobs retry ${job.id}`);
  }
  return lines;
}

/** Whether `job` is a queued job with every field its lines read, as `jobs get` answers one whole. */
function hasQueuedJobLineFields(
  job: Partial<AnyJob>
): job is QueuedJobLineFields & { readonly kind: "job" } {
  return (
    job.kind === "job" && QUEUED_JOB_LINE_FIELDS.every(field => field in job)
  );
}

/** The lines `jobs get`, `cancel` and `resume` print for one run or queued job. */
function jobLines(job: Partial<AnyJob>): string[] {
  if (hasQueuedJobLineFields(job)) return queuedJobLines(job);
  // A run's lines only for what says it is a run: a projection that left `kind` out could be
  // either, and JSON keeps the fields it asked for rather than reading a queued job as a run.
  if (job.kind !== "run" || job.id === undefined || job.state === undefined) {
    return JSON.stringify(job, null, 2).split("\n");
  }
  return runLines(job as ShownRun);
}

type ShownRun = Partial<RunJob> & Pick<RunJob, "id" | "state">;

/** The progress line of a run that has counts, or none. */
function runProgressLines(job: ShownRun): string[] {
  if (job.counts === undefined) return [];
  return [
    `  ${progressLine({
      stage: job.stage ?? null,
      state: job.state,
      counts: Object.fromEntries(
        job.counts.map(count => [
          count.name,
          { done: count.done, total: count.total },
        ])
      ),
    })}`,
  ];
}

/** What a person should know of a run as it stands: asked to stop, no runner, or failed. */
function runNoticeLines(job: ShownRun): string[] {
  const lines: string[] = [];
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
  return lines;
}

/** A finished run's result, indented under its heading, or none. */
function runResultLines(job: ShownRun): string[] {
  if (job.state !== "done" || job.result === undefined) return [];
  return [
    "  Result:",
    ...JSON.stringify(job.result, null, 2)
      .split("\n")
      .map(line => `    ${line}`),
  ];
}

/** The lines `jobs get`, `cancel` and `resume` print for one long run. */
function runLines(job: ShownRun): string[] {
  return [
    `Run ${job.id} · ${job.operation ?? "unknown"} · ${job.state.replaceAll("_", " ")}`,
    ...runProgressLines(job),
    ...runNoticeLines(job),
    ...runResultLines(job),
  ];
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

/** The queue, for a person who may read queued jobs, or the answer that `id` is not to be found. */
function queueOrNotFound(runs: OperationRunsContext, id: string): SiteQueue {
  const queue = queueFor(runs);
  if (queue === undefined) {
    throw NextlyError.notFound({ logContext: { runId: id } });
  }
  return queue;
}

/** The queued job a plan is about, read, or the answer that none is to be found. */
async function queuedJobFor(
  runs: OperationRunsContext,
  id: string
): Promise<{ queue: SiteQueue; row: JobRow }> {
  const queue = queueOrNotFound(runs, id);
  const row = await queuedJobRow(queue, id);
  if (row === null) throw NextlyError.notFound({ logContext: { runId: id } });
  return { queue, row };
}

/**
 * A queued job as a cancel or retry plan reads it: what the plan's fingerprint is taken over. The
 * stored facts the queue's rule acts on, never a status worked out from the clock, so a plan made
 * a moment earlier still matches.
 */
function queuedPlanTarget(row: JobRow): Record<string, unknown> {
  return {
    id: row.id,
    task: row.slug,
    state: row.state,
    attempts: row.attemptCount,
    cancelRequested: row.cancelRequestedAt !== null,
    // Retry does something else to a Stuck job, so a plan made before it became Stuck no longer
    // matches.
    stuck: row.stuckSince !== null,
  };
}

/** The plan to cancel queued job `id`: what the queue's rule does for the job as it stands. */
async function queuedCancelPlan(
  runs: OperationRunsContext,
  id: string
): Promise<OperationPlanDraft> {
  const { queue, row } = await queuedJobFor(runs, id);
  const job = queuedJobOf(row, new Date(), queue.registry);
  return {
    steps: [
      job.status === "running"
        ? `Cancel job ${job.id} (${job.task}): its current attempt finishes, and it is not tried again.`
        : `Cancel job ${job.id} (${job.task}), which is ${job.status}: it never runs.`,
    ],
    triggers: [],
    target: queuedPlanTarget(row),
  };
}

type ListInput = z.output<typeof LIST_INPUT>;
type ListCursor = NonNullable<ReturnType<typeof cursorRead>>;
type RunListQuery = Parameters<OperationRunsContext["record"]["list"]>[0];
type ListedRun = Awaited<
  ReturnType<OperationRunsContext["record"]["list"]>
>[number];

/** The run states a `--state` asks the run record for; every one where none is asked. */
function runStatesFor(state: ListInput["state"]) {
  if (state === undefined) return undefined;
  // `retrying` and `stuck` are a queued job's alone: no run is in either.
  if (state === "retrying" || state === "stuck") return [];
  return [state];
}

/**
 * Which runs a list may read by the operation that started them: those the person follows (and
 * of them the one operation asked for), or, for a person who follows every run, the one asked for.
 */
function runKindsFor(
  runs: OperationRunsContext,
  operation: string | undefined
): Pick<RunListQuery, "kind" | "kinds"> {
  if (runs.follows !== "all") {
    return {
      kinds:
        operation === undefined
          ? runs.follows
          : runs.follows.filter(kind => kind === operation),
    };
  }
  return operation === undefined ? {} : { kind: operation };
}

/**
 * The long runs a list page reads, newest first: one more than the page holds, to know whether a
 * next page exists without counting. None for a list of queued jobs or of a queued job's state.
 */
async function listedRuns(
  runs: OperationRunsContext,
  input: ListInput,
  limit: number,
  after: ListCursor | undefined
): Promise<readonly ListedRun[]> {
  const runStates = runStatesFor(input.state);
  if (input.kind === "job" || runStates?.length === 0) return [];
  return runs.record.list({
    limit: limit + 1,
    ...(runStates === undefined ? {} : { states: runStates }),
    ...runKindsFor(runs, input.operation),
    ...(after === undefined ? {} : { after }),
  });
}

/**
 * The queued jobs a list page reads, newest first and one more than the page holds: only for a
 * person who follows every run, and none in a list held to long runs or to one long operation's.
 */
async function listedQueuedJobs(
  runs: OperationRunsContext,
  input: ListInput,
  limit: number,
  after: ListCursor | undefined
): Promise<readonly ListedQueuedJob[]> {
  if (input.kind === "run" || input.operation !== undefined) return [];
  const queue = queueFor(runs);
  if (queue === undefined) return [];
  return queuedJobsPage(queue, {
    limit: limit + 1,
    ...(input.state === undefined ? {} : { state: input.state }),
    ...(after === undefined
      ? {}
      : { before: { at: after.queuedAt, id: after.id } }),
  });
}

/**
 * Both sources merged into one page, newest first: the cursor is the last item shown, and what
 * either source holds past it comes on the next page.
 */
async function mergedPage(input: {
  foundRuns: readonly ListedRun[];
  foundJobs: readonly ListedQueuedJob[];
  limit: number;
  fields: readonly JobField[] | undefined;
  door: Door;
}) {
  const merged = [
    ...input.foundRuns.map(run => ({
      position: { at: run.queuedAt, id: run.id },
      item: async (): Promise<AnyJob> => ({
        kind: "run",
        ...(await jobOf(run, undefined, input.door)),
      }),
    })),
    ...input.foundJobs.map(found => ({
      position: found.position,
      item: (): Promise<AnyJob> => Promise.resolve(found.job),
    })),
  ].sort((a, b) => newerFirst(a.position, b.position));
  const page = merged.slice(0, input.limit);
  const items = await Promise.all(
    page.map(async each => picked(listed(await each.item()), input.fields))
  );
  const last = page.at(-1);
  return {
    items,
    meta: {
      limit: input.limit,
      next:
        merged.length > input.limit && last !== undefined
          ? cursorOf(last.position)
          : null,
      total: null,
      truncated: false,
    },
  };
}

const jobsListOperation = defineOperation({
  id: "jobs.list",
  // 2: items are long runs (`kind: "run"`) or queued jobs (`kind: "job"`), and a state may be
  // `retrying`.
  version: 2,
  command: ["jobs", "list"],
  aliases: [],
  summary: "List background runs and queued jobs, newest first",
  description:
    "Lists the background runs you may follow (backups, imports, data copies, bulk AI jobs and every other long operation's run), newest first, each with its state and progress so far, and beside them the site's queued jobs, each with its task, status and attempts. Each item's kind says which it is: run or job. Only the runs of operations whose permission you hold are listed, and no queued jobs, unless you hold manage-background-jobs. Filter with kind, state or operation (runs only); pages with limit and after; reads only. Call jobs.get with an id for one run's result or one job's attempts.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: BACKGROUND_RUN,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The newest runs and jobs", input: {} },
    { summary: "Runs and jobs still under way", input: { state: "running" } },
    {
      summary: "Queued jobs that failed",
      input: { kind: "job", state: "failed" },
    },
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
    const foundRuns = await listedRuns(runs, input, limit, after);
    const foundJobs = await listedQueuedJobs(runs, input, limit, after);
    return mergedPage({
      foundRuns,
      foundJobs,
      limit,
      fields: input.fields,
      door: context.door,
    });
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No runs or jobs."]
      : listText({
          items: result.items,
          columns: ["id", "kind", "operation", "task", "state", "createdAt"],
          page: result.meta,
          command: style.again,
          color: style.color,
        }),
});

const jobsGetOperation = defineOperation({
  id: "jobs.get",
  // 2: it may answer a queued job (`kind: "job"`) as well as a long run (`kind: "run"`).
  version: 2,
  command: ["jobs", "get"],
  // The run's ID is the word after the command: `nextly jobs get <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Show a background run's or queued job's state, progress and result",
  description:
    "Reads one background run by its id: its state (queued, running, waiting_for_approval, paused, failed, cancelled, done), its stage and counts so far and, once done, its result in the output shape of the long operation that started it. Given a queued job's id instead (with manage-background-jobs), reads that job: its task, its status (waiting, retrying, running, succeeded, stuck, failed, cancelled), its attempts and its last error. The kind field says which it is. Reads only; call it again to follow a run, never the long operation, which starts another.",
  input: ONE_INPUT,
  output: z.union([JOB.partial(), QUEUED_JOB.partial()]),
  level: "read",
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
  // 2: it may answer a queued job (`kind: "job"`) as well as a long run (`kind: "run"`).
  version: 2,
  command: ["jobs", "cancel"],
  // The run's ID is the word after the command: `nextly jobs cancel <id>`.
  positional: ["id"],
  aliases: [],
  summary:
    "Ask a background run to stop, keeping what it did, or cancel a queued job",
  description:
    "Asks a background run to stop at its next safe point: at once where no step is under way (queued, paused, waiting for approval, or its runner stopped), otherwise at the end of its current step. What it already did is kept, and what its writes held back (webhooks, cache updates) is released for that much. A cancelled run never goes on. Answers the run as it stands, with its counts so far. Given a queued job's id instead (with manage-background-jobs), cancels that job: a waiting, retrying, stuck or failed one ends as cancelled and never runs; a running one finishes its current attempt and is not tried again. A recurring sweep, and a job that already finished, are refused.",
  input: STEER_INPUT,
  output: ANY_JOB,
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
    const runs = runsOf(context);
    const run = await runs.record.get(input.id);
    if (run === null) return queuedCancelPlan(runs, input.id);
    const atOnce =
      run.state === "queued" ||
      run.state === "paused" ||
      run.state === "waiting_for_approval" ||
      run.runnerStopped;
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
  run: async (context, input): Promise<AnyJob> => {
    const runs = runsOf(context);
    // The run record first, as the plan read it: a long run's passes are never cancelled as
    // queued jobs.
    if ((await runs.record.get(input.id)) === null) {
      return cancelQueuedJob(
        queueOrNotFound(runs, input.id),
        input.id,
        personOf(context)
      );
    }
    const run = await runs.record.cancel(input.id);
    return runJobOf(run, runs, context.door);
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
    const run = await resumeRun(runs.record, input.id, context.door);
    return runJobOf(run, runs, context.door);
  },
  text: job => jobLines(job),
});

const jobsRetryOperation = defineOperation({
  id: "jobs.retry",
  version: 1,
  command: ["jobs", "retry"],
  // The job's ID is the word after the command: `nextly jobs retry <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Queue a failed job again",
  description:
    "Queues a failed job of the site's queue again (manage-background-jobs): the same job, with the same id, input and run-as person, and a fresh set of attempts, due at once; the next pass of the queue runs it. A stuck job (a recurring one that ran out of attempts and keeps trying on a slow schedule) is instead made due at once, keeping its attempts: a success ends it, and a failure leaves it stuck and is reported again. Refused for a job that is neither failed nor stuck, for a stuck one being tried right now, for one whose run-as person is deleted or deactivated, and for a recurring sweep that is not stuck. A long run is never retried: resume it with jobs.resume, which goes on from where it stopped. A repeat of a retry that already took effect changes nothing. Answers the job as it stands.",
  input: STEER_INPUT,
  output: QUEUED_JOB,
  level: "change",
  effects: {
    ...READS,
    // The job runs again, and what it does may reach outside the site (its webhooks, its email).
    outside: true,
  },
  doors: ["local", "site"],
  permission: BACKGROUND_RUN,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Queue a failed job again",
      input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const runs = runsOf(context);
    await refuseLongRun(runs, input.id);
    const { queue, row } = await queuedJobFor(runs, input.id);
    // The status the jobs screen shows, worked out in one place, says whether it is Stuck.
    const job = queuedJobOf(row, new Date(), queue.registry);
    return {
      steps: [
        job.status === "stuck"
          ? `Try stuck job ${row.id} (${row.slug}) on the next pass, keeping its attempts: a failure leaves it stuck and is reported again.`
          : `Queue job ${row.id} (${row.slug}) again: the same job, with a fresh set of attempts, due at once.`,
      ],
      triggers: [],
      target: queuedPlanTarget(row),
    };
  },
  run: async (context, input) => {
    const runs = runsOf(context);
    await refuseLongRun(runs, input.id);
    return retryQueuedJob(
      queueOrNotFound(runs, input.id),
      input.id,
      personOf(context)
    );
  },
  text: job => queuedJobLines(job),
});

/** What one pass of the queue did, as the trigger route answers it. */
const PASS_OUTPUT = z.object({
  claimed: z.number(),
  done: z.number(),
  failed: z.number(),
  retried: z.number(),
  cancelled: z.number(),
  unrecorded: z.number(),
});

const jobsRunOperation = defineOperation({
  id: "jobs.run",
  version: 1,
  command: ["jobs", "run"],
  aliases: [],
  summary: "Run one pass of the job queue now",
  description:
    "Runs one pass of the site's job queue now, as its scheduled trigger does, rather than waiting for the next one: queues the recurring sweeps that are due, then runs up to 10 due jobs, within 20 seconds. Each job runs as the person it was queued as, never as you, so this lets no one do more than they could; it only makes work already queued happen now. Answers how many jobs it claimed, and how each ended. A pass that stops early loses nothing: the next one goes on.",
  input: z.object({}).strict(),
  output: PASS_OUTPUT,
  level: "change",
  effects: {
    destroys: false,
    // Each pass runs whatever is due when it runs.
    idempotent: false,
    // The jobs it runs may send webhooks and email.
    outside: true,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: { kind: "permission", name: MANAGE_BACKGROUND_JOBS },
  dryRun: true,
  long: false,
  examples: [{ summary: "Run the queue now", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: () =>
    Promise.resolve({
      // Whatever is due when it runs: no list of jobs, which would be out of date by then.
      steps: [
        "Run one pass of the site's job queue now, as its scheduled trigger does: up to 10 due jobs, each as the person it was queued as.",
      ],
      triggers: [],
      target: {},
    }),
  run: async () => {
    const pass = await runQueuePass();
    return {
      claimed: pass.claimed,
      done: pass.done,
      failed: pass.failed,
      retried: pass.retried,
      cancelled: pass.cancelled,
      unrecorded: pass.unrecorded,
    };
  },
  text: pass => [
    pass.claimed === 0
      ? "Ran a pass of the job queue: no job was due."
      : `Ran a pass of the job queue: ${pass.claimed} claimed, ${pass.done} done, ${pass.failed} failed, ${pass.retried} to be tried again, ${pass.cancelled} cancelled.`,
  ],
});

/** A long run named to `jobs retry`: refused, naming the command that goes on with it. */
async function refuseLongRun(
  runs: OperationRunsContext,
  id: string
): Promise<void> {
  const run = await runs.record.get(id);
  if (run === null) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `This is a long run, which is resumed rather than retried: nextly jobs resume ${id}`,
    logContext: { runId: id, kind: run.kind },
  });
}

/** The operations that read and steer background work, by ID. */
export const JOBS_OPERATION_IDS = Object.freeze({
  list: jobsListOperation.id,
  get: jobsGetOperation.id,
  run: jobsRunOperation.id,
  retry: jobsRetryOperation.id,
  cancel: jobsCancelOperation.id,
  resume: jobsResumeOperation.id,
});

export const JOBS_OPERATIONS: readonly OperationDefinition[] = [
  jobsListOperation,
  jobsGetOperation,
  jobsRunOperation,
  jobsRetryOperation,
  jobsCancelOperation,
  jobsResumeOperation,
];
