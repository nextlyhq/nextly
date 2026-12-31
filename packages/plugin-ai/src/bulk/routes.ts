import { randomUUID } from "node:crypto";

import {
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
  type RunSteerer,
  type RunView,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { TASK_NAMED } from "../budgets/rules";
import { jsonBody } from "../keys/routes";
import { monthOf } from "../ledger/month";
import { KEEP_MONTHS, oldestKeptMonth } from "../ledger/rollup";
import type { AIRuntime } from "../runtime";

import {
  bulkCaller,
  jobToSteer,
  managesSettings,
  mayReadJob,
  maySteerJob,
  onlyPersonResumes,
  readerOf,
  shownJob,
} from "./access";
import { assertRoom, budgetsLeft } from "./budgets";
import {
  askedOf,
  bulkTask,
  confirmedOf,
  estimatedAt,
  estimateJob,
  planOf,
} from "./estimate";
import { BULK_KIND, jobInputOf, type JobInput, type JobTask } from "./job";
import { costKept } from "./price";
import {
  frontOf,
  inTurn,
  jobInFront,
  liveJobs,
  queueOf,
  queuesOf,
  sameTask,
  startedBefore,
  type LiveJob,
} from "./queue";
import {
  jobDetail,
  jobOf,
  jobView,
  mayWait,
  type Job,
  type JobDetail,
  type JobView,
} from "./view";

/** A job is its starter's and the managers' to see: no cache keeps an answer. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/** The most jobs a list answers, and how many of the newest that are over it looks among. */
const LIST_MOST = 20;
const PAGE = 100;
const PAGES = 5;

/** One task, by both of its names, or every task. */
const LIST_QUERY = z
  .strictObject({
    owner: TASK_NAMED.owner.optional(),
    name: TASK_NAMED.name.optional(),
  })
  .refine(({ owner, name }) => (owner === undefined) === (name === undefined));

/**
 * How long a call that moves a watched job along may go on starting entries:
 * short, as somebody waits for its answer. An entry under way isn't cut off.
 */
const ADVANCE_MS = 5_000;

/** The run `run` as a job's detail; it was made here, so it can be read. */
async function detailOf(
  ctx: PluginRouteContext,
  run: RunView
): Promise<JobDetail> {
  const job = jobOf(run);
  if (job === null) {
    throw NextlyError.internal({
      logContext: { reason: "ai-bulk-run-unreadable", runId: run.id },
    });
  }
  const reader = readerOf(ctx);
  const inFront = mayWait(job)
    ? await jobInFront(ctx.services.runs, {
        id: run.id,
        task: job.input.task,
        startedAt: job.position.startedAt,
      })
    : null;
  return jobDetail(ctx.db, job, inFront, {
    maySteer: await maySteerJob(reader, run),
    managesSettings: await managesSettings(reader),
    startedByYou: run.startedBy === reader.id,
  });
}

/**
 * Whether `run` is the job `asked` asks for: `person`'s own, of the same
 * estimate, on the same API key or signed in alike. One asked to stop isn't: it
 * does no more than the entry under way.
 */
function isSameJob(
  run: RunView,
  person: string | null,
  asked: JobInput
): boolean {
  const input = jobInputOf(run.input);
  return (
    run.startedBy === person &&
    !run.cancelRequested &&
    input?.confirm === asked.confirm &&
    input.startedOn === asked.startedOn
  );
}

/** The {@link isSameJob} jobs `person` has going, the first started first. */
async function sameJobs(
  ctx: PluginRouteContext,
  person: string | null,
  asked: JobInput
): Promise<readonly RunView[]> {
  const place = ({ run, position }: LiveJob) => ({
    id: run.id,
    startedAt: position.startedAt,
  });
  return (await liveJobs(ctx.services.runs, asked.task))
    .filter(({ run }) => isSameJob(run, person, asked))
    .sort((a, b) => (startedBefore(place(a), place(b)) ? -1 : 1))
    .map(({ run }) => run);
}

/** The newest runs of jobs that are over in one of `states`, as many as are looked among. */
async function* endedRuns(
  ctx: PluginRouteContext,
  states: readonly RunView["state"][]
): AsyncGenerator<RunView> {
  let last: RunView | undefined;
  for (let page = 0; page < PAGES; page += 1) {
    const runs = await ctx.services.runs.list({
      kind: BULK_KIND,
      states,
      limit: PAGE,
      ...(last === undefined
        ? {}
        : { after: { queuedAt: last.queuedAt, id: last.id } }),
    });
    yield* runs;
    last = runs.at(-1);
    if (runs.length < PAGE) return;
  }
}

/** `at` in whole seconds, which is all SQLite keeps of a run's end. */
const secondOf = (at: Date): number => Math.floor(at.getTime() / 1_000);

/**
 * The {@link isSameJob} job that ended in the second `since`, when the estimate
 * now confirmed was made, or later: done, or stopped before its end, which a
 * resume goes on with. That estimate was of this very job, and its confirm may
 * have been answered with it before. An estimate made once the job had ended is
 * another matter, and starts a job; one of the same second can't be told from
 * one before, and is taken for it, since the other mistake pays twice. Never
 * the one just `started`.
 */
async function endedSince(
  ctx: PluginRouteContext,
  person: string | null,
  asked: JobInput,
  since: Date,
  started?: string
): Promise<RunView | undefined> {
  for await (const run of endedRuns(ctx, ["done", "failed"])) {
    if (
      run.id !== started &&
      run.endedAt !== null &&
      secondOf(run.endedAt) >= secondOf(since) &&
      isSameJob(run, person, asked)
    ) {
      return run;
    }
  }
  return undefined;
}

/**
 * The one job that goes on of those started for the same estimate: the first.
 * Two estimates of one job can be confirmed at the same instant, as from two
 * windows, and neither start then finds the other's. Each looks again once its
 * own is recorded, so the later look finds both, and cancels every one but the
 * first. The other may be over by then, begun and done between the two looks:
 * the one just started would do its work again, and is cancelled.
 */
async function onlyOne(
  ctx: PluginRouteContext,
  started: RunView,
  asked: JobInput,
  since: Date
): Promise<RunView> {
  const person = started.startedBy;
  // Those that go on first: one that ends after that look is found by the next.
  const [first, ...others] = await sameJobs(ctx, person, asked);
  const over = await endedSince(ctx, person, asked, since, started.id);
  const extra = over === undefined ? others.map(({ id }) => id) : [started.id];
  for (const id of extra) {
    // One that ended meanwhile, or that the other start cancelled, is over.
    await ctx.services.runs.cancel(id).catch(() => undefined);
  }
  return over ?? first ?? started;
}

/**
 * Starts the job a person confirmed. Refused where it is no longer the one
 * they were shown, and where a budget applies to a model with no price, since
 * its first entry would be. The same job asked for twice is started once: by
 * one estimate for good, at the same instant too, and by another made before
 * the first job ended. A person's sign-in and each of their API keys start
 * their own.
 */
async function startJob(
  req: Request,
  ctx: PluginRouteContext,
  runtime: AIRuntime
): Promise<{ detail: JobDetail; started: boolean }> {
  const caller = await bulkCaller(ctx);
  const { asked, shown, confirm } = confirmedOf(await jsonBody(req));
  const now = new Date();
  const plan = await planOf(ctx.db, runtime, caller, asked, now);
  if (plan.shown !== shown) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This isn't the job that was estimated: its entries, its model or its price differ. Nothing was started. Ask for the estimate again, then confirm it.",
      logContext: { reason: "ai-bulk-estimate-stale" },
    });
  }
  if (typeof plan.entryCost !== "number") {
    const budgets = await budgetsLeft(
      ctx.db,
      asked.task,
      caller.user.id,
      null,
      now
    );
    if (budgets.some(each => each.applies)) throw plan.entryCost;
  }
  const input: JobInput = {
    ...asked,
    confirm: shown,
    startId: randomUUID(),
    startedOn: ctx.caller?.apiKeyId ?? null,
    entryCost: costKept(plan.entryCost),
  };
  const since = estimatedAt(confirm);
  const same =
    (await sameJobs(ctx, caller.user.id, input))[0] ??
    (await endedSince(ctx, caller.user.id, input, since));
  if (same !== undefined) {
    return { detail: await detailOf(ctx, same), started: false };
  }
  const run = await ctx.services.runs.start({
    kind: BULK_KIND,
    input,
    as: caller,
    // Core knows a start by its person alone, and a job is its key's too.
    once: JSON.stringify([input.startedOn, confirm]),
  });
  // One found under this estimate may be well on its way, or over. Its own,
  // which a runner may have taken up already, is held to the others.
  if (jobInputOf(run.input)?.startId !== input.startId) {
    return { detail: await detailOf(ctx, run), started: false };
  }
  const first = await onlyOne(ctx, run, input, since);
  return { detail: await detailOf(ctx, first), started: first.id === run.id };
}

/**
 * Refuses to go on with a job so old that the ledger's rows of its first
 * entries may be rolled up into the monthly totals, which name no job: what it
 * spent couldn't be told any more.
 */
function assertCounted({ run, position }: Job): void {
  if (monthOf(new Date(position.startedAt)) >= oldestKeptMonth(new Date())) {
    return;
  }
  throw NextlyError.conflict({
    reason: "state",
    message: `This job was started more than ${KEEP_MONTHS} months ago, and what it spent is no longer kept by job, so it can't go on. Cancel it, then start a new one with the entries that are left.`,
    logContext: { reason: "ai-bulk-too-old", runId: run.id },
  });
}

/** A resume's body: nothing, or the new price it agrees to. */
const RESUME_BODY = z.strictObject({
  entryMicroUsd: z.number().int().nonnegative().nullable().optional(),
});

/**
 * Resumes a job for its starter, whichever signed-in person asks; an API key is
 * refused before anything is looked up. One that paused because the
 * price changed is resumed only by a request that says the new price back, so
 * nobody agrees to a price they weren't shown. Refused with the budget's own
 * refusal while a budget it uses has no room for one more entry, so a resume
 * that could only pause again isn't made.
 */
async function resumeJob(
  req: Request,
  ctx: PluginRouteContext,
  runtime: AIRuntime
): Promise<JobDetail> {
  onlyPersonResumes(ctx);
  const job = await jobToSteer(ctx, readerOf(ctx));
  const { run, input } = job;
  const said = RESUME_BODY.safeParse(await jsonBody(req));
  if (!said.success) {
    throw NextlyError.invalidInput({
      message:
        'Send {}, or { "entryMicroUsd": the job\'s newPrice.entryMicroUsd } where it asks about a new price.',
      logContext: { reason: "ai-bulk-resume-invalid" },
    });
  }
  const { newPrice } = jobView(job, null);
  if (newPrice !== null && said.data.entryMicroUsd !== newPrice.entryMicroUsd) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "The price changed since this job was agreed to, so it wasn't resumed. Look at its new price, then resume it with that.",
      logContext: { reason: "ai-bulk-new-price-not-agreed", runId: run.id },
    });
  }
  bulkTask(input.task);
  assertCounted(job);
  await assertRoom(ctx.db, runtime, input.task, run.startedBy);
  // The job as it was judged above: one that paused anew since asks again.
  const { step } = run;
  return detailOf(ctx, await ctx.services.runs.resume(run.id, { step }));
}

/** The task a list is asked for, by both of its names, or undefined for every task. */
function taskAsked(req: Request): JobTask | undefined {
  const query = LIST_QUERY.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  if (!query.success) {
    throw NextlyError.invalidInput({
      message: "Name a task with ?owner=<plugin>&name=<task>, or none.",
      logContext: { reason: "ai-bulk-query-invalid" },
    });
  }
  const { owner, name } = query.data;
  return owner === undefined || name === undefined
    ? undefined
    : { owner, name };
}

/**
 * The newest jobs that are over, of `task` where one is asked for, that
 * `reader` is shown: `most` at the most, none of `listed`, which ended since
 * they were read.
 */
async function endedJobs(
  ctx: PluginRouteContext,
  reader: RunSteerer,
  task: JobTask | undefined,
  listed: ReadonlySet<string>,
  most: number
): Promise<readonly Job[]> {
  const jobs: Job[] = [];
  if (most === 0) return jobs;
  for await (const run of endedRuns(ctx, ["done", "failed", "cancelled"])) {
    const job = (await mayReadJob(reader, run)) ? jobOf(run) : null;
    if (
      job !== null &&
      !listed.has(run.id) &&
      (task === undefined || sameTask(job.input.task, task))
    ) {
      jobs.push(job);
      if (jobs.length === most) break;
    }
  }
  return jobs;
}

/**
 * The jobs the caller is shown, of one task where `req` names it, newest first.
 * Where there are more than a list answers, those that aren't over go before
 * those that are, and among them the one each queue waits for before any other:
 * left out, nobody could resume or cancel it, and nothing behind it would move.
 */
async function listJobs(
  req: Request,
  ctx: PluginRouteContext
): Promise<JobView[]> {
  const task = taskAsked(req);
  const reader = readerOf(ctx);
  // Read once: the list and each job's place are of the same moment.
  const queues = queuesOf(await liveJobs(ctx.services.runs, task));
  const jobs: Job[] = [];
  for (const { run } of inTurn(queues)) {
    if (jobs.length === LIST_MOST) break;
    const job = (await mayReadJob(reader, run)) ? jobOf(run) : null;
    if (job !== null) jobs.push(job);
  }
  const listed = new Set(jobs.map(({ run }) => run.id));
  const most = LIST_MOST - jobs.length;
  jobs.push(...(await endedJobs(ctx, reader, task, listed, most)));
  const place = ({ run, position }: Job) => ({
    id: run.id,
    startedAt: position.startedAt,
  });
  return jobs
    .sort((a, b) => (startedBefore(place(a), place(b)) ? 1 : -1))
    .map(job =>
      jobView(
        job,
        mayWait(job)
          ? frontOf(queueOf(queues, job.input.task), place(job))
          : null
      )
    );
}

/**
 * The routes of AI jobs over many entries:
 *
 * - `POST /bulk/estimate`: what a job would do and cost, with nothing sent;
 * - `POST /bulk/jobs`: starts the one estimated, by its `confirm`;
 * - `GET /bulk/jobs?owner=&name=`: those the caller is shown;
 * - `GET /bulk/jobs/:id`: one, with what waits for review and its cost now;
 * - `POST /bulk/jobs/:id/cancel` and `/resume`: stop it, or go on from where it
 *   stopped, by its starter or whoever manages the AI settings. A resume is a
 *   signed-in person's alone;
 * - `POST /bulk/jobs/:id/advance`: move it along now, as a page that watches it
 *   does, so it goes on where nothing drains the site's jobs queue.
 */
export function bulkRoutes(runtime: AIRuntime): PluginRoute[] {
  return [
    {
      method: "POST",
      path: "/bulk/estimate",
      checksAccess: true,
      handler: async (req, ctx) => {
        const caller = await bulkCaller(ctx);
        const asked = askedOf(await jsonBody(req));
        return respondDoc(
          await estimateJob(
            ctx.db,
            runtime,
            caller,
            asked,
            await managesSettings(readerOf(ctx))
          ),
          PRIVATE
        );
      },
    },
    {
      method: "POST",
      path: "/bulk/jobs",
      checksAccess: true,
      handler: async (req, ctx) => {
        const { detail, started } = await startJob(req, ctx, runtime);
        return respondMutation(
          started ? "The job is started." : "This job is already started.",
          detail,
          { ...PRIVATE, status: started ? 201 : 200 }
        );
      },
    },
    {
      method: "GET",
      path: "/bulk/jobs",
      checksAccess: true,
      handler: async (req, ctx) => {
        const jobs = await listJobs(req, ctx);
        return respondList(
          jobs,
          {
            total: jobs.length,
            page: 1,
            limit: LIST_MOST,
            totalPages: 1,
            hasNext: false,
            hasPrev: false,
          },
          PRIVATE
        );
      },
    },
    {
      method: "GET",
      path: "/bulk/jobs/:id",
      checksAccess: true,
      handler: async (_req, ctx) => {
        const { run } = await shownJob(ctx, readerOf(ctx));
        return respondDoc(await detailOf(ctx, run), PRIVATE);
      },
    },
    {
      method: "POST",
      path: "/bulk/jobs/:id/cancel",
      checksAccess: true,
      handler: async (_req, ctx) => {
        const { run } = await jobToSteer(ctx, readerOf(ctx));
        const cancelled = await ctx.services.runs.cancel(run.id);
        return respondMutation(
          cancelled.state === "cancelled"
            ? "The job is cancelled."
            : "The job stops once the entry under way ends.",
          await detailOf(ctx, cancelled),
          PRIVATE
        );
      },
    },
    {
      method: "POST",
      path: "/bulk/jobs/:id/resume",
      checksAccess: true,
      handler: async (req, ctx) =>
        respondMutation(
          "The job is resumed.",
          await resumeJob(req, ctx, runtime),
          PRIVATE
        ),
    },
    {
      method: "POST",
      path: "/bulk/jobs/:id/advance",
      checksAccess: true,
      handler: async (_req, ctx) => {
        const reader = readerOf(ctx);
        const { run } = await jobToSteer(ctx, reader);
        const { ran } = await ctx.services.runs.driveNow(run.id, {
          maxDurationMs: ADVANCE_MS,
        });
        const now = await shownJob(ctx, reader);
        return respondMutation(
          ran ? "The job moved along." : "Nothing is due now.",
          await detailOf(ctx, now.run),
          PRIVATE
        );
      },
    },
  ];
}
