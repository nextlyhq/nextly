import type { PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

/**
 * What suggestions and drafts reach once the plugin has started: its
 * database and its dialect, its activity log and its jobs.
 * Handed over at the start, since a run's steps are given the runtime, not
 * the plugin's context.
 */
export interface SuggestionSite {
  readonly db: PluginContext["db"];
  readonly dialect: PluginContext["dialect"];
  readonly audit: PluginContext["audit"];
  readonly jobs: Pick<PluginContext["services"]["jobs"], "queue">;
  readonly logger: PluginContext["logger"];
}

const started = new WeakMap<AIRuntime, SuggestionSite>();

/** Keeps what suggestions reach, when `runtime`'s plugin starts. */
export function startSuggestions(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    dialect: ctx.dialect,
    audit: ctx.audit,
    jobs: { queue: args => ctx.services.jobs.queue(args) },
    logger: ctx.logger,
  });
}

/**
 * What suggestions reach for `runtime`, or nothing before its plugin
 * started: a runtime whose plugin never starts (a unit test running the
 * pipeline over a site of its own) has nowhere to keep a suggestion.
 */
export function suggestionsOf(runtime: AIRuntime): SuggestionSite | undefined {
  return started.get(runtime);
}
