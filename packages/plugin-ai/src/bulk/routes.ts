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

import { bulkCaller, jobsShownTo, jobToSteer, shownJob } from "./access";
import {
  askedOf,
  budgetsLeft,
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

/** The run `run` as a job's detail; it was made here, so it can be read. */
function detailOf(ctx: PluginRouteContext, run: RunView): Promise<JobDetail> {
  const job = jobOf(run);
  if (job === null) {
    throw NextlyError.internal({
      logContext: { reason: "ai-bulk-run-unreadable", runId: run.id },
    });
  }
  return jobDetail(ctx.db, job);
}

/**
 * Starts the job a person confirmed. Refused where it is no longer the one
 * they were shown, and where a budget applies to a model with no price, since
 * its first entry would be. The same job asked for twice, as by a second
 * press of the button, is started once.
 */
async function startJob(
  req: Request,
  ctx: PluginRouteContext,
  runtime: AIRuntime
): Promise<{ detail: JobDetail; started: boolean }> {
  const caller = await bulkCaller(ctx);
  const { confirm, ...asked } = confirmedOf(await jsonBody(req));
  const now = new Date();
  const plan = await planOf(ctx.db, runtime, caller, asked, now);
  if (plan.confirm !== confirm) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This isn't the job that was estimated: its entries, its model or its price differ. Nothing was started. Ask for the estimate again, then confirm it.",
      logContext: { reason: "ai-bulk-estimate-stale" },
    });
  }
  if (typeof plan.entryCost !== "number") {
    const budgets = await budgetsLeft(ctx.db, asked.task, caller.user.id, now);
    if (budgets.some(each => each.limitMicroUsd !== null)) throw plan.entryCost;
  }
  const same = (await liveJobs(ctx.services.runs, asked.task)).find(
    ({ run }) =>
      run.startedBy === caller.user.id && jobOf(run)?.input.confirm === confirm
  );
  if (same !== undefined) {
    return { detail: await detailOf(ctx, same.run), started: false };
  }
  const run = await ctx.services.runs.start({
    kind: BULK_KIND,
    input: { ...asked, confirm },
    as: caller,
  });
  return { detail: await detailOf(ctx, run), started: true };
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
  const { run, input } = await jobToSteer(ctx);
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
  const isShown = await jobsShownTo(ctx);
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
      const job = isShown(run) ? jobOf(run) : null;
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
 *   stopped, by its starter or whoever manages the AI settings.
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
          await estimateJob(ctx.db, runtime, caller, asked),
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
      handler: async (_req, ctx) =>
        respondDoc(await jobDetail(ctx.db, await shownJob(ctx)), PRIVATE),
    },
    {
      method: "POST",
      path: "/bulk/jobs/:id/cancel",
      checksAccess: true,
      handler: async (_req, ctx) => {
        const { run } = await jobToSteer(ctx);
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
  ];
}
