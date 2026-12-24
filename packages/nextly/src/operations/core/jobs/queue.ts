/**
 * The job queue's side of `nextly jobs`: the jobs that hooks, plugins and the site's own sweeps
 * queue (`nextly_jobs`), read and steered beside the long runs the run record keeps, so one
 * `jobs` group reads both.
 *
 * Every write goes through the jobs domain's own rules, the ones the REST routes and the Direct
 * API call: `retryJob` and `cancelJob` decide what each does for each state, and `runJobsPass`
 * runs a pass of the queue. Who may is decided before any of this is reached: the queue is the
 * site's whole background work, so only a person who holds `manage-background-jobs` reaches it,
 * which the run path's access step has already judged (it answers `follows: "all"` for them, and
 * checks `manage-background-jobs` itself for `jobs run`). The rules are therefore called as the
 * site's trusted code, with the acting person recorded as the one who acted, as the activity row
 * and the job's own history name them.
 *
 * A long run's passes are jobs of the queue too (`nextly:data-run`). They are left out here: the
 * run they serve is listed as itself, and steering a pass behind its run's back would leave the
 * run's record saying one thing and its runner doing another.
 *
 * @module operations/core/jobs/queue
 * @experimental
 */
import type { RequestActor } from "../../../auth/request-actor";
import { container } from "../../../di/container";
import { getLoggerFromDI } from "../../../dispatcher/helpers/di";
import { DATA_RUN_JOB_SLUG } from "../../../domains/data/runs/data-run-job";
import {
  JOB_DISPLAY_STATUSES,
  storedNarrowingFor,
  storedStatesFor,
  type JobDisplayStatus,
} from "../../../domains/jobs/job-display-status";
import { toJobListRow } from "../../../domains/jobs/job-list-row";
import {
  cancelJob,
  installedJobPersonActionDeps,
  retryJob,
  type JobPersonActionDeps,
} from "../../../domains/jobs/job-person-actions";
import type { JobRegistry } from "../../../domains/jobs/job-registry";
import type {
  JobsRepository,
  JobRow,
  JobSummaryRow,
} from "../../../domains/jobs/jobs-repository";
import {
  runJobsPass,
  type JobsPassDatabase,
} from "../../../domains/jobs/jobs-runner";
import type { RunJobsResult } from "../../../domains/jobs/run-jobs";
import { NextlyError } from "../../../errors/nextly-error";
import type { JobState } from "../../../schemas/jobs/types";
import type { OperationContext, RunPerson } from "../../definition";

/** A queued job's states, in the words the long runs use, and `retrying` and `stuck`. */
export const QUEUED_JOB_STATES = Object.freeze([
  "queued",
  "retrying",
  "stuck",
  "running",
  "done",
  "failed",
  "cancelled",
] as const);

export type QueuedJobState = (typeof QUEUED_JOB_STATES)[number];

/**
 * The states a queued job shows as, in the words the long runs use, so one `state` column and one
 * `--state` filter read both. `retrying` and `stuck` are the queue's own: an attempt failed and
 * another is due, or a recurring job ran out of attempts and keeps trying on a slow schedule, which
 * no long run has.
 */
const QUEUED_JOB_STATE: Readonly<Record<JobDisplayStatus, QueuedJobState>> =
  Object.freeze({
    waiting: "queued",
    retrying: "retrying",
    running: "running",
    succeeded: "done",
    stuck: "stuck",
    failed: "failed",
    cancelled: "cancelled",
  });

/**
 * A queued job as `nextly jobs` reports it: `kind: "job"`, beside a long run's `kind: "run"`.
 *
 * @experimental
 */
export interface QueuedJob {
  readonly kind: "job";
  readonly id: string;
  /** The job type, as registered: `nextly:webhook-drain`. */
  readonly task: string;
  readonly state: QueuedJobState;
  /** What the queue itself calls its status (`waiting`, `retrying`, ...). */
  readonly status: JobDisplayStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly runAt: string | null;
  readonly nextAttemptAt: string | null;
  /** Whether it is one of the site's recurring sweeps, which every pass queues again. */
  readonly sweep: boolean;
  readonly cancelRequested: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Where a queued job stands in a list ordered newest first: when it was queued, then its ID. */
export interface QueuePosition {
  readonly at: Date;
  readonly id: string;
}

/** A queued job, and where it stands in the list. */
export interface ListedQueuedJob {
  readonly job: QueuedJob;
  readonly position: QueuePosition;
}

function iso(date: Date | null): string | null {
  return date === null ? null : date.toISOString();
}

/**
 * `row` as `nextly jobs` reports it, made from the queue's own list row (`toJobListRow`), so its
 * status is the one the jobs screen shows, worked out in one place.
 */
export function queuedJobOf(
  row: JobSummaryRow,
  now: Date,
  registry: Pick<JobRegistry, "get">
): QueuedJob {
  const listed = toJobListRow(row, now, registry);
  return {
    kind: "job",
    id: listed.id,
    task: listed.slug,
    state: QUEUED_JOB_STATE[listed.status],
    status: listed.status,
    attempts: listed.attemptCount,
    lastError: listed.lastError,
    runAt: iso(listed.runAt),
    nextAttemptAt: iso(listed.nextAttemptAt),
    sweep: listed.sweep,
    cancelRequested: listed.cancelRequestedAt !== null,
    createdAt: listed.createdAt.toISOString(),
    updatedAt: listed.updatedAt.toISOString(),
  };
}

/**
 * The installed site's queue: its repository, its job types, and what the domain's Retry and
 * Cancel need. Read from the site's services, which a door that keeps runs has started. What Retry
 * and Cancel need (the database's row locks, the run-as check, the alerts) is gathered only when
 * one of them runs, so reading the queue asks for no more than a read needs.
 */
export interface SiteQueue {
  readonly repository: JobsRepository;
  readonly registry: JobRegistry;
  deps(): JobPersonActionDeps;
}

export function siteQueue(): SiteQueue {
  if (!container.has("jobsRepository") || !container.has("jobRegistry")) {
    throw NextlyError.internal({
      logContext: { reason: "jobs-queue-unregistered" },
    });
  }
  return {
    repository: container.get<JobsRepository>("jobsRepository"),
    registry: container.get<JobRegistry>("jobRegistry"),
    deps: installedJobPersonActionDeps,
  };
}

/** The job with this ID, or null where there is none, or it is a long run's pass. */
export async function queuedJobRow(
  queue: SiteQueue,
  id: string
): Promise<JobRow | null> {
  const row = await queue.repository.findById(id);
  return row === null || row.slug === DATA_RUN_JOB_SLUG ? null : row;
}

/** The display statuses that show as `state`, or every one where no state is asked for. */
function statusesShowing(
  state: string | undefined
): readonly JobDisplayStatus[] {
  return state === undefined
    ? JOB_DISPLAY_STATUSES
    : JOB_DISPLAY_STATUSES.filter(status => QUEUED_JOB_STATE[status] === state);
}

/**
 * How the database is asked for the rows that can show as `statuses`: one status exactly as the
 * jobs screen narrows to it, the Stuck mark included, so `stuck` never reads every waiting job,
 * and `running` by the lease as well, since every stored state can show as running and a page of
 * running jobs would otherwise read past every finished one; several by the union of their stored
 * states.
 */
function narrowingFor(statuses: readonly JobDisplayStatus[]): {
  states: readonly JobState[];
  stuck?: "only";
  running?: "only";
} {
  const [only, ...others] = statuses;
  if (only !== undefined && others.length === 0) {
    const narrowing = storedNarrowingFor(only);
    return only === "running" ? { ...narrowing, running: "only" } : narrowing;
  }
  return {
    states: [
      ...new Set<JobState>(statuses.flatMap(status => storedStatesFor(status))),
    ],
  };
}

/**
 * One page of the queue's rows in the list's order, narrowed as `narrowing` says, a running job
 * being one whose lease is live at `now`, the instant each row's status is then worked out at.
 */
function queueRows(
  queue: SiteQueue,
  narrowing: ReturnType<typeof narrowingFor>,
  limit: number,
  before: QueuePosition | undefined,
  now: Date
): Promise<JobSummaryRow[]> {
  return queue.repository.listPage({
    limit,
    states: narrowing.states,
    ...(narrowing.stuck === undefined ? {} : { stuck: narrowing.stuck }),
    ...(narrowing.running === undefined ? {} : { runningAt: now }),
    exceptSlugs: [DATA_RUN_JOB_SLUG],
    ...(before === undefined
      ? {}
      : { before: { createdAt: before.at, id: before.id } }),
  });
}

/**
 * Up to `limit` queued jobs older than `before`, newest first, of those that show as `state`.
 *
 * Several statuses are stored alike (waiting, retrying, stuck and running are all `pending`, told
 * apart by attempts, the Stuck mark and a live lease), so the database is asked for the stored
 * states and each row's status is then worked out as the jobs screen works it out; rows it leaves
 * out are read past, in further pages of the same order, until `limit` are found or none are left.
 * Nothing a page leaves out is ever older than what it shows, so a cursor at the last job shown
 * skips none.
 */
export async function queuedJobsPage(
  queue: SiteQueue,
  input: {
    readonly limit: number;
    readonly state?: string;
    readonly before?: QueuePosition;
  }
): Promise<ListedQueuedJob[]> {
  const statuses = statusesShowing(input.state);
  if (statuses.length === 0) return [];
  const narrowing = narrowingFor(statuses);
  const now = new Date();
  const found: ListedQueuedJob[] = [];
  let before = input.before;
  for (;;) {
    const rows = await queueRows(queue, narrowing, input.limit, before, now);
    for (const row of rows) {
      const job = queuedJobOf(row, now, queue.registry);
      if (!statuses.includes(job.status)) continue;
      found.push({ job, position: { at: row.createdAt, id: row.id } });
      if (found.length === input.limit) return found;
    }
    const last = rows.at(-1);
    if (rows.length < input.limit || last === undefined) return found;
    before = { at: last.createdAt, id: last.id };
  }
}

/** The person recorded as having acted, from the run's access. */
function actorOf(person: RunPerson): RequestActor {
  return { type: "user", id: person.id };
}

/** The person a run acts as, which every run of these operations has. */
export function personOf(context: OperationContext): RunPerson {
  if (context.access.kind !== "person") {
    throw NextlyError.internal({
      logContext: {
        reason: "jobs-queue-operation-without-person",
        access: context.access.kind,
      },
    });
  }
  return context.access.person;
}

/**
 * Cancel a queued job as `person`, by the domain's rule: trusted, since the access step already
 * judged `manage-background-jobs`, with `person` recorded as the one who cancelled it.
 */
export async function cancelQueuedJob(
  queue: SiteQueue,
  id: string,
  person: RunPerson
): Promise<QueuedJob> {
  const { job } = await cancelJob(queue.deps(), {
    id,
    caller: null,
    actor: actorOf(person),
  });
  return queuedJobOf(job, new Date(), queue.registry);
}

/** Retry a failed queued job as `person`, by the domain's rule, as `cancelQueuedJob` does. */
export async function retryQueuedJob(
  queue: SiteQueue,
  id: string,
  person: RunPerson
): Promise<QueuedJob> {
  const { job } = await retryJob(queue.deps(), {
    id,
    caller: null,
    actor: actorOf(person),
  });
  return queuedJobOf(job, new Date(), queue.registry);
}

/**
 * Bounds for one pass run from a command, the same the trigger route gives one: a pass that stops
 * early loses nothing, since the next one goes on from the same table.
 */
const PASS_BATCH_SIZE = 10;
const PASS_MAX_DURATION_MS = 20_000;

/** Run one pass of the site's queue, as its scheduled trigger runs one. */
export function runQueuePass(): Promise<RunJobsResult> {
  if (!container.has("adapter") || !container.has("jobRegistry")) {
    throw NextlyError.internal({
      logContext: { reason: "jobs-queue-unregistered" },
    });
  }
  return runJobsPass(
    container.get<JobsPassDatabase>("adapter"),
    container.get<JobRegistry>("jobRegistry"),
    {
      batchSize: PASS_BATCH_SIZE,
      maxDurationMs: PASS_MAX_DURATION_MS,
      // Said, as the trigger route says it: a sweep that can't be queued otherwise stops
      // silently while the pass reports no work.
      onSweepError: (error, slug) =>
        getLoggerFromDI()?.error("A sweep could not be queued", {
          slug,
          error: error instanceof Error ? error.message : String(error),
        }),
    }
  );
}
