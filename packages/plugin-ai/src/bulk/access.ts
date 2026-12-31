import {
  checkBulkAIJobAs,
  NextlyError,
  type PluginRouteContext,
  type PluginRouteIdentity,
  type RunSteerer,
  type RunView,
} from "@nextlyhq/plugin-sdk";
import type { AIPermissionKey } from "nextly/ai-contract";

import { AI_PERMISSION_REFS } from "../permissions";

import { BULK_KIND, jobInputOf } from "./job";
import { jobOf, type Job } from "./view";

/** One of the AI permissions, spelled as stored (`use-ai`). */
const slugOf = (key: AIPermissionKey): string =>
  `${AI_PERMISSION_REFS[key].action}-${AI_PERMISSION_REFS[key].resource}`;

/** "Use AI" and "Run bulk AI jobs", spelled as stored. */
export const USE_PERMISSION: string = slugOf("use");
export const BULK_PERMISSION: string = slugOf("bulk");
const MANAGE = slugOf("manage");

/** What whoever starts, resumes or cancels a job holds, and each of its steps needs. */
export const BULK_NEEDS: readonly string[] = [USE_PERMISSION, BULK_PERMISSION];

/**
 * Whether `reader` is shown the job `run`: every job where they manage the AI
 * settings, else their own while they may run bulk jobs. The one rule, for the
 * package's routes and for `nextly jobs`.
 */
export async function mayReadJob(
  reader: RunSteerer,
  run: RunView
): Promise<boolean> {
  if (await reader.holds(MANAGE)) return true;
  return reader.id === run.startedBy && reader.holds(BULK_PERMISSION);
}

/**
 * Whether `steerer` may cancel, resume or move along the job `run`, while they
 * may run bulk jobs themselves: any job where they manage the AI settings, else
 * their own. One of a person's API keys steers only the jobs started on that
 * very key, as a key does no more than was made for it; the person, signed in,
 * steers those started on their keys too. The one rule, as above.
 */
export async function maySteerJob(
  steerer: RunSteerer,
  run: RunView
): Promise<boolean> {
  for (const permission of BULK_NEEDS) {
    if (!(await steerer.holds(permission))) return false;
  }
  if (await steerer.holds(MANAGE)) return true;
  if (steerer.id !== run.startedBy) return false;
  return (
    steerer.apiKeyId === undefined ||
    steerer.apiKeyId === jobInputOf(run.input)?.startedOn
  );
}

/** The route's caller, who must be signed in or on an API key. */
function callerOf(
  ctx: PluginRouteContext
): NonNullable<PluginRouteContext["caller"]> {
  if (ctx.caller === null || ctx.user === null) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-bulk-no-caller" },
    });
  }
  return ctx.caller;
}

/** The route's caller as the rules above ask about them, each permission asked once. */
export function readerOf(ctx: PluginRouteContext): RunSteerer {
  const caller = callerOf(ctx);
  const asked = new Map<string, Promise<boolean>>();
  return {
    id: String(ctx.user?.id),
    ...(caller.apiKeyId === undefined ? {} : { apiKeyId: caller.apiKeyId }),
    holds: permission => {
      const ref = Object.values(AI_PERMISSION_REFS).find(
        ({ action, resource }) => `${action}-${resource}` === permission
      );
      if (ref === undefined) return Promise.resolve(false);
      const held =
        asked.get(permission) ?? caller.can(ref.action, ref.resource);
      asked.set(permission, held);
      return held;
    },
  };
}

/** Whether `reader` manages the AI settings. */
export function managesSettings(reader: RunSteerer): Promise<boolean> {
  return reader.holds(MANAGE);
}

/** The caller, refused unless they may run bulk AI jobs. */
export async function bulkCaller(
  ctx: PluginRouteContext
): Promise<PluginRouteIdentity> {
  const identity = await callerOf(ctx).identity();
  await checkBulkAIJobAs(identity);
  return identity;
}

/**
 * Refuses a resume to whoever isn't signed in themselves: an API key resumes no
 * job, its own included, as `nextly jobs resume` is refused to every key. A
 * resume spends again after a pause, so a person decides it; a key may still
 * cancel the jobs it may steer.
 */
export function onlyPersonResumes(ctx: PluginRouteContext): void {
  if (callerOf(ctx).authMethod === "session") return;
  throw NextlyError.personOnly({
    doing: "resume an AI job",
    logContext: { reason: "ai-bulk-resume-not-a-person" },
  });
}

/** The job the path names, where `reader` is shown it; any other isn't there. */
export async function shownJob(
  ctx: PluginRouteContext,
  reader: RunSteerer
): Promise<Job> {
  const run = await ctx.services.runs.get(ctx.params["id"] ?? "");
  const job =
    run !== null && run.kind === BULK_KIND && (await mayReadJob(reader, run))
      ? jobOf(run)
      : null;
  if (job === null) {
    throw NextlyError.notFound({
      logContext: { reason: "ai-bulk-job-not-found" },
    });
  }
  return job;
}

/** The job the path names, refused to whoever is shown it but may not steer it. */
export async function jobToSteer(
  ctx: PluginRouteContext,
  reader: RunSteerer
): Promise<Job> {
  const job = await shownJob(ctx, reader);
  if (!(await maySteerJob(reader, job.run))) {
    throw NextlyError.forbidden({
      logContext: { reason: "ai-bulk-job-not-theirs-to-steer" },
    });
  }
  return job;
}
