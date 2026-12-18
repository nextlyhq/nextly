import type { PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

/**
 * What the cache reaches once the plugin has started: the plugin's database,
 * its jobs and its logger. Handed over at the start, since a run's steps are
 * given the runtime, not the plugin's context.
 */
export interface CacheSite {
  readonly db: PluginContext["db"];
  readonly jobs: Pick<PluginContext["services"]["jobs"], "queue">;
  readonly logger: PluginContext["logger"];
}

/** The site each runtime's plugin started in, as the cache reads it. */
const started = new WeakMap<AIRuntime, CacheSite>();

/** Keeps what the cache reaches, when `runtime`'s plugin starts. */
export function startCache(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    // Read from the context when a job is queued, not at the start: the
    // services are the context's to hand out, and only the clean-up queues.
    jobs: { queue: args => ctx.services.jobs.queue(args) },
    logger: ctx.logger,
  });
}

/**
 * What the cache reaches for `runtime`, or nothing before its plugin
 * started: a runtime whose plugin never starts (a unit test running the
 * pipeline over a site of its own) keeps and finds no answers.
 */
export function cacheOf(runtime: AIRuntime): CacheSite | undefined {
  return started.get(runtime);
}
