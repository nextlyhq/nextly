import {
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
  type RunView,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { checkSpend } from "../budgets/check";
import { TASK_NAMED } from "../budgets/rules";
import { jsonBody } from "../keys/routes";
import type { AIRuntime } from "../runtime";

import {
  bulkCaller,
  jobToSteer,
  managesSettings,
  mayReadJob,
  maySteerJob,
  readerOf,
  shownJob,
} from "./access";
import { budgetsLeft } from "./budgets";
import {
  askedOf,
  bulkTask,
  confirmedOf,
  estimateJob,
  planOf,
} from "./estimate";
import { BULK_KIND } from "./job";
import { liveJobs } from "./queue";
import { jobDetail, jobOf, jobView, type Job, type JobDetail } from "./view";

/** A job is its starter's and the managers' to see: no cache keeps an answer. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/** The most jobs a list answers, and how many of the newest runs it looks among. */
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
  return jobDetail(ctx.db, job, {
    maySteer: await maySteerJob(reader, run),
    managesSettings: await managesSettings(reader),
  });
}

/**
 * Starts the job a person confirmed. Refused where it is no longer the one
 * they were shown, and where a budget applies to a model with no price, since
 * its first entry would be. The same job asked for twice is started once: by
 * one estimate for good, at the same instant too, and by another while the
 * first job isn't over.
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
  const same = (await liveJobs(ctx.services.runs, asked.task)).find(
    ({ run }) =>
      run.startedBy === caller.user.id && jobOf(run)?.input.confirm === shown
  );
  if (same !== undefined) {
    return { detail: await detailOf(ctx, same.run), started: false };
  }
  const run = await ctx.services.runs.start({
    kind: BULK_KIND,
    input: { ...asked, confirm: shown },
    as: caller,
    once: confirm,
  });
  return {
    detail: await detailOf(ctx, run),
    // One found under this estimate may be well on its way, or over.
    started: run.state === "queued",
  };
}

/**
 * Resumes a job for its starter, whoever asks. Refused with the budget's own
 * refusal while a budget it uses has no room for one more entry, so a resume
 * that could only pause again isn't made.
 */
async function resumeJob(
  ctx: PluginRouteContext,
  runtime: AIRuntime
): Promise<JobDetail> {
  const { run, input } = await jobToSteer(ctx, readerOf(ctx));
  const { owner, name, role, declaration } = bulkTask(input.task);
  await checkSpend(
    ctx.db,
    runtime.options.providers,
    {
      task: { ...declaration, owner, name },
      role: await runtime.role(role),
      personId: run.startedBy,
    },
    new Date()
  );
  return detailOf(ctx, await ctx.services.runs.resume(run.id));
}

/** The newest jobs the caller is shown, of one task where `req` names it. */
async function listJobs(
  req: Request,
  ctx: PluginRouteContext
): Promise<readonly Job[]> {
  const query = LIST_QUERY.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  if (!query.success) {
    throw NextlyError.invalidInput({
      message: "Name a task with ?owner=<plugin>&name=<task>, or none.",
      logContext: { reason: "ai-bulk-query-invalid" },
    });
  }
  const reader = readerOf(ctx);
  const asked = query.data;
  const jobs: Job[] = [];
  let last: RunView | undefined;
  for (let page = 0; page < PAGES && jobs.length < LIST_MOST; page += 1) {
    const runs = await ctx.services.runs.list({
      kind: BULK_KIND,
      limit: PAGE,
      ...(last === undefined
        ? {}
        : { after: { queuedAt: last.queuedAt, id: last.id } }),
    });
    for (const run of runs) {
      const job = (await mayReadJob(reader, run)) ? jobOf(run) : null;
      if (
        job !== null &&
        (asked.owner === undefined ||
          (job.input.task.owner === asked.owner &&
            job.input.task.name === asked.name))
      ) {
        jobs.push(job);
      }
    }
    last = runs.at(-1);
    if (runs.length < PAGE) break;
  }
  return jobs.slice(0, LIST_MOST);
}

/**
 * The routes of AI jobs over many entries:
 *
 * - `POST /bulk/estimate`: what a job would do and cost, with nothing sent;
 * - `POST /bulk/jobs`: starts the one estimated, by its `confirm`;
 * - `GET /bulk/jobs?owner=&name=`: the newest the caller is shown;
 * - `GET /bulk/jobs/:id`: one, with what waits for review and its cost now;
 * - `POST /bulk/jobs/:id/cancel` and `/resume`: stop it, or go on from where it
 *   stopped, by its starter or whoever manages the AI settings;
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
        const jobs = (await listJobs(req, ctx)).map(jobView);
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
      handler: async (_req, ctx) =>
        respondMutation(
          "The job is resumed.",
          await resumeJob(ctx, runtime),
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
