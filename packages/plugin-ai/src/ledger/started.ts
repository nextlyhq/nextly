import type { PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

/**
 * What the ledger and the budgets reach once the plugin has started: the
 * plugin's database, its Inbox items, its jobs and its logger. Handed over
 * at the start, since a run's steps are given the runtime, not the plugin's
 * context.
 */
export interface LedgerSite {
  readonly db: PluginContext["db"];
  /** Present when the plugin declares its Inbox kinds, which it always does. */
  readonly notices: PluginContext["notices"];
  readonly jobs: Pick<PluginContext["services"]["jobs"], "queue">;
  readonly logger: PluginContext["logger"];
}

/** The site each runtime's plugin started in, as the ledger reads it. */
const started = new WeakMap<AIRuntime, LedgerSite>();

/** Keeps what the ledger reaches, when `runtime`'s plugin starts. */
export function startLedger(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    notices: ctx.notices,
    // Read from the context when a job is queued, not at the start: the
    // services are the context's to hand out, and only the clean-up queues.
    jobs: { queue: args => ctx.services.jobs.queue(args) },
    logger: ctx.logger,
  });
}

/**
 * What the ledger reaches for `runtime`, or nothing before its plugin
 * started. The plugin starts before any run of its site, so a run of the
 * site always finds it; a runtime whose plugin never starts (a unit test
 * running the pipeline over a site of its own) has no ledger to write to and
 * no budgets to read.
 */
export function ledgerOf(runtime: AIRuntime): LedgerSite | undefined {
  return started.get(runtime);
}
