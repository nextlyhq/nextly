import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";


/**
 * What a job's steps, and an operation that starts one, reach once the plugin
 * has started: its database, its own runs and its logger. Handed over at the
 * start, since neither is given the plugin's context.
 */
export interface BulkSite {
  readonly db: PluginContext["db"];
  readonly runs: Pick<
    PluginContext["services"]["runs"],
    "list" | "start" | "cancel"
  >;
  readonly logger: PluginContext["logger"];
}

const started = new WeakMap<AIRuntime, BulkSite>();

/** Keeps what a job's steps reach, when `runtime`'s plugin starts. */
export function startBulk(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    runs: {
      list: options => ctx.services.runs.list(options),
      start: request => ctx.services.runs.start(request),
      cancel: id => ctx.services.runs.cancel(id),
    },
    logger: ctx.logger,
  });
}

/** What a job's steps reach; a step taken before the plugin started is refused. */
export function bulkSiteOf(runtime: AIRuntime): BulkSite {
  const site = started.get(runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-bulk-not-started" },
    });
  }
  return site;
}
