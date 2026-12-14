/**
 * How a running plugin reports how far along its setup is.
 *
 * A plugin's declaration names the page that holds its setup, but a
 * package.json cannot hold a site's progress, so the running plugin reports
 * it: `admin.setup.progress` names one of its own `GET` routes, and the route
 * answers `{ done, total }`, built here from the plugin's own steps. The
 * Plugins screen reads that route, with the route's own permission, and says
 * "Finish setup · 2 of 4"; it never lists the steps, which stay on the
 * plugin's own page.
 *
 * @experimental The setup report is new, and its shape may change before
 *   plugin installs are stable.
 * @module setup-progress
 */
import type { PluginAdminConfig } from "nextly";

/** Where a plugin's setup lives, as `admin.setup` names it. */
export type PluginAdminSetup = NonNullable<PluginAdminConfig["setup"]>;

/** How many of a plugin's setup steps are done, and how many there are. */
export interface PluginSetupProgress {
  /** The steps done, from 0 to `total`. */
  readonly done: number;
  /** The steps that apply to this site. 0 means the plugin has no setup here. */
  readonly total: number;
}

/** One setup step, as a plugin's own checklist holds it. */
export interface PluginSetupStep {
  readonly done: boolean;
}

/**
 * The progress a plugin's setup route answers: how many of `steps` are done,
 * and how many there are. Each step is one the site has to do, as the
 * plugin's own checklist lists it; leave out a step that does not apply to
 * this site rather than counting it done.
 *
 * ```ts
 * handler: async (_req, ctx) =>
 *   respondDoc(pluginSetupProgress(await readChecklist(ctx))),
 * ```
 */
export function pluginSetupProgress(
  steps: Iterable<PluginSetupStep>
): PluginSetupProgress {
  let done = 0;
  let total = 0;
  for (const step of steps) {
    total += 1;
    // Only `true` counts: a step read from stored state that is anything
    // else has not been done.
    if (step.done === true) done += 1;
  }
  return { done, total };
}
