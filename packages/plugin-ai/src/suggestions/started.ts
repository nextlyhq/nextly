import type { PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

/**
 * What suggestions reach once the plugin has started: its database and
 * dialect, its activity log and its jobs. Handed over at the start, since a
 * run's steps are given the runtime, not the plugin's context.
 */
export interface SuggestionSite {
  readonly db: PluginContext["db"];
  readonly dialect: PluginContext["dialect"];
  readonly audit: PluginContext["audit"];
  readonly jobs: Pick<PluginContext["services"]["jobs"], "queue">;
}

const started = new WeakMap<AIRuntime, SuggestionSite>();

/** Keeps what suggestions reach, when `runtime`'s plugin starts. */
export function startSuggestions(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    dialect: ctx.dialect,
    audit: ctx.audit,
    jobs: { queue: args => ctx.services.jobs.queue(args) },
  });
}

/** What suggestions reach for `runtime`, or nothing before its plugin started. */
export function suggestionsOf(runtime: AIRuntime): SuggestionSite | undefined {
  return started.get(runtime);
}
