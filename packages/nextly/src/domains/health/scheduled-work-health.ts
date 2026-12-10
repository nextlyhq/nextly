/**
 * Whether scheduled work is running, as the admin is handed it: the rule's
 * answer (`scheduled-work-state`) in plain JSON, read at most once for one
 * request however many of its readers ask.
 *
 * System health's line, its Needs attention items and the admin's own read
 * (`api/scheduled-work`) all take the answer from here, so none of them works
 * "late" out a second way: each shows a part of the one answer. The Inbox
 * alert is opened or fixed from it too, as it is read.
 *
 * @module domains/health/scheduled-work-health
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { WidgetScope } from "../widgets/widget-scope";

import type { ScheduledWorkHealth } from "./health-types";
import type { ScheduledWorkState } from "./scheduled-work-state";

export type { ScheduledWorkHealth } from "./health-types";

/**
 * Where the documentation says what the two levels mean and how to set up a
 * runner on each host: the jobs page's section on it.
 */
export const SCHEDULED_WORK_DOCS =
  "https://nextlyhq.com/docs/jobs#when-scheduled-work-stops";

/** The rule's answer as plain JSON: its instant as ISO text. */
function scheduledWorkHealth(state: ScheduledWorkState): ScheduledWorkHealth {
  return {
    level: state.level,
    lastPassStartedAt: state.lastPassStartedAt?.toISOString() ?? null,
    missedReleases: state.overdueReleases,
  };
}

/** The key the answer is kept under in one request's shared work. */
const SCOPE_KEY = "health:scheduled-work";

/** What one read may be given: the request's instant, and its shared work. */
export interface ScheduledWorkReadOptions {
  /** The moment the answer is for; now by default. */
  now?: Date;
  /**
   * The work one request shares between its readers. Given, the answer is
   * read once for the request and handed to every reader that asks after the
   * first; the System health card and Needs attention, answered in one
   * dashboard batch, then read it once between them.
   */
  scope?: WidgetScope;
}

/**
 * Whether scheduled work is late, not running, or fine, as plain JSON.
 *
 * The loader sorts the jobs still waiting by when they were created, which
 * no index covers, so a request that asks in several places asks through one
 * `scope` and reads it once. Throws when the database cannot be read: no
 * answer is not "fine".
 */
export function readScheduledWorkHealth(
  adapter: DrizzleAdapter,
  options: ScheduledWorkReadOptions = {}
): Promise<ScheduledWorkHealth> {
  const read = async () => {
    // Loaded when asked: System health's problem list is read by every core
    // widget's declaration, and the loader brings the jobs and releases
    // repositories with it, which none of them needs until a read is made.
    const { readScheduledWorkState } = await import(
      "./read-scheduled-work-state"
    );
    // The Inbox alert follows the same answer, opened or fixed as it is
    // read; loaded when asked, as the rule is. Read before the answer, so a
    // healthy answer closes only what stood before it.
    const { recordScheduledWorkAlert, scheduledWorkAlertsBefore } =
      await import("./scheduled-work-alert");
    const before = await scheduledWorkAlertsBefore();
    const health = scheduledWorkHealth(
      await readScheduledWorkState(
        adapter,
        options.now === undefined ? {} : { now: options.now }
      )
    );
    await recordScheduledWorkAlert(adapter, health, before, options.now);
    return health;
  };
  return options.scope === undefined
    ? read()
    : options.scope.getOrCompute(SCOPE_KEY, read);
}
