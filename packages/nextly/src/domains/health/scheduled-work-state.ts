/**
 * Whether the site's scheduled work is running: the one rule every reader of
 * that question asks, so System health, the admin's banners and a long data
 * run never disagree about it.
 *
 * Scheduled work (queued jobs, releases, a single document's scheduled
 * publish) runs only when something calls the jobs trigger. A trigger that
 * stopped, or was never set up, cannot say so itself, so the answer is worked
 * out on read from what the database holds: when the last pass started, when
 * the site first started, and how much work is waiting.
 *
 * - Late (warning): no pass started in the last 15 minutes, or ever, and a job
 *   has been due for more than 15 minutes.
 * - Not running (critical): no pass started in the last 15 minutes, or ever,
 *   and a release or a single document's scheduled publish is overdue by the
 *   releases domain's Overdue rule. That is due work on its own, with or
 *   without a job queued for it: a runner that never ran queues nothing.
 * - Nothing while the site is new (first started under an hour ago) and no
 *   pass has ever run, so a fresh install has time to set up its cron; and
 *   nothing under `next dev`, where nobody is expected to run one.
 *
 * Pure: it takes the stored times, the counts, the time now and the run mode,
 * and reads no database, clock or environment of its own, so the same inputs
 * always give the same answer. `readScheduledWorkState` gathers the inputs.
 *
 * @module domains/health/scheduled-work-state
 */

import { LATE_QUEUED_EMAIL_MS } from "../email/queued-email-warning";

import type { ScheduledWorkLevel } from "./health-types";

/**
 * How long without a pass, and how long a job may be due, before scheduled
 * work counts as late. The same 15 minutes as queued email's server-log
 * warning, shared rather than restated, so the log and the admin call the
 * same jobs late.
 */
export const SCHEDULED_WORK_LATE_AFTER_MS: typeof LATE_QUEUED_EMAIL_MS =
  LATE_QUEUED_EMAIL_MS;

/**
 * How long a new site that has never run a pass is left alone: an hour from
 * its first start, enough to set up a cron, and short because a scheduled
 * release is due in hours.
 */
export const NEW_SITE_GRACE_MS = 60 * 60_000;

/**
 * How the site runs: `development` under `next dev`, where scheduled work is
 * never reported; `production` for every other run (`next start`, a server of
 * its own, a test), staging included. The run mode, not the site's role.
 */
export type ScheduledWorkRunMode = "development" | "production";

/** The inputs the rule takes, and nothing else. */
export interface ScheduledWorkInputs {
  /** When the last jobs pass started, or `null` when none ever has. */
  lastPassStartedAt: Date | null;
  /** When the site first started, or `null` when that was never recorded. */
  firstStartedAt: Date | null;
  /** The moment the answer is for. */
  now: Date;
  runMode: ScheduledWorkRunMode;
  /** How many jobs have been due for more than 15 minutes. */
  jobsDueOverLateWindow: number;
  /**
   * How many releases, single-document schedules among them, are overdue by
   * the releases domain's Overdue rule.
   */
  overdueReleases: number;
}

/** Nothing to report, late (a warning) or not running (critical). */
export type { ScheduledWorkLevel };

/** The answer. */
export interface ScheduledWorkState {
  level: ScheduledWorkLevel;
  /** When the last pass started, or `null` for "never". */
  lastPassStartedAt: Date | null;
  /** How many releases were missed: the overdue count the answer was given. */
  overdueReleases: number;
}

/** Whether scheduled work is late, not running, or fine, from the inputs alone. */
export function scheduledWorkState(
  inputs: ScheduledWorkInputs
): ScheduledWorkState {
  const {
    lastPassStartedAt,
    firstStartedAt,
    now,
    runMode,
    jobsDueOverLateWindow,
    overdueReleases,
  } = inputs;
  const answer = (level: ScheduledWorkLevel): ScheduledWorkState => ({
    level,
    lastPassStartedAt,
    overdueReleases,
  });

  // Nobody runs a cron under `next dev`; saying so there would be noise.
  if (runMode === "development") return answer("none");

  // A pass that started within the window proves the trigger is running. A
  // stored time ahead of `now` (another server's clock) counts as recent only
  // within the same window: one further ahead is a clock that is wrong, and
  // trusting it would hide a stopped trigger for as long as it is ahead.
  if (
    lastPassStartedAt !== null &&
    Math.abs(now.getTime() - lastPassStartedAt.getTime()) <=
      SCHEDULED_WORK_LATE_AFTER_MS
  ) {
    return answer("none");
  }

  // A new site that has never run a pass has an hour to set its trigger up.
  // Only while no pass has ever run: one that ran and stopped is reported at
  // once. Without a recorded first start there is no grace to give.
  if (
    lastPassStartedAt === null &&
    firstStartedAt !== null &&
    now.getTime() - firstStartedAt.getTime() < NEW_SITE_GRACE_MS
  ) {
    return answer("none");
  }

  // Due work decides the level: a missed release is critical whether or not
  // any job is queued, and a late job alone is a warning.
  if (overdueReleases > 0) return answer("not-running");
  if (jobsDueOverLateWindow > 0) return answer("late");
  return answer("none");
}
