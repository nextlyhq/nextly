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

import { BULK_KIND } from "./job";
import { jobOf, type Job } from "./view";

/** One of the AI permissions, spelled as stored (`use-ai`). */
const slugOf = (key: AIPermissionKey): string =>
  `${AI_PERMISSION_REFS[key].action}-${AI_PERMISSION_REFS[key].resource}`;

/** What whoever starts, resumes or cancels a job holds, and each of its steps needs. */
export const BULK_NEEDS: readonly string[] = [slugOf("use"), slugOf("bulk")];

/** A route's caller, who must be signed in or on an API key. */
type Caller = NonNullable<PluginRouteContext["caller"]>;

function callerOf(ctx: PluginRouteContext): Caller {
  if (ctx.caller === null || ctx.user === null) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-bulk-no-caller" },
    });
  }
  return ctx.caller;
}

/** Whether the caller holds one of the AI permissions. */
const holds = (caller: Caller, key: AIPermissionKey): Promise<boolean> =>
  caller.can(AI_PERMISSION_REFS[key].action, AI_PERMISSION_REFS[key].resource);

/** The caller, refused unless they may run bulk AI jobs. */
export async function bulkCaller(
  ctx: PluginRouteContext
): Promise<PluginRouteIdentity> {
  const identity = await callerOf(ctx).identity();
  await checkBulkAIJobAs(identity);
  return identity;
}

/**
 * Which jobs the caller is shown: their own while they may run bulk jobs, and
 * every one where they manage the AI settings.
 */
export async function jobsShownTo(
  ctx: PluginRouteContext
): Promise<(run: RunView) => boolean> {
  const caller = callerOf(ctx);
  if (await holds(caller, "manage")) return () => true;
  if (!(await holds(caller, "bulk"))) return () => false;
  const own = String(ctx.user?.id);
  return run => run.startedBy === own;
}

/** The job the path names, where the caller is shown it; any other isn't there. */
export async function shownJob(ctx: PluginRouteContext): Promise<Job> {
  const isShown = await jobsShownTo(ctx);
  const run = await ctx.services.runs.get(ctx.params["id"] ?? "");
  const job =
    run !== null && run.kind === BULK_KIND && isShown(run) ? jobOf(run) : null;
  if (job === null) {
    throw NextlyError.notFound({
      logContext: { reason: "ai-bulk-job-not-found" },
    });
  }
  return job;
}

/**
 * The job the path names, for a caller who may cancel or resume it: one they
 * are shown, while they may run bulk jobs themselves.
 */
export async function jobToSteer(ctx: PluginRouteContext): Promise<Job> {
  const job = await shownJob(ctx);
  await bulkCaller(ctx);
  return job;
}

/** The same rule for `nextly jobs cancel` and `nextly jobs resume`. */
export async function maySteerJob(
  steerer: RunSteerer,
  run: RunView
): Promise<boolean> {
  for (const permission of BULK_NEEDS) {
    if (!(await steerer.holds(permission))) return false;
  }
  return (
    steerer.id === run.startedBy || (await steerer.holds(slugOf("manage")))
  );
}
