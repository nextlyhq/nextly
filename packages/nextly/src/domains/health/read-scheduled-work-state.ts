/**
 * Whether scheduled work is running, read from the database now: the inputs
 * the rule (`scheduled-work-state`) takes, gathered in four small reads, and
 * its answer. The one call for any server code that needs the answer.
 *
 * Each input comes from the domain that owns its question, never a copy:
 *
 * - the two stored times, from `nextly_meta` (`scheduled-work-times`);
 * - whether a job has been due for more than 15 minutes, from the job
 *   queue's own due rule (`JobsRepository.findDue`) read as of 15 minutes
 *   ago, as queued email's warning reads it;
 * - how many releases and single-document schedules are overdue, from the
 *   releases domain's own count of its Needs attention tab narrowed to
 *   overdue, so "overdue" is decided there and nowhere else.
 *
 * Unscoped: it counts every release, whoever asks, so a caller that shows
 * the answer to a person decides what that person may see of it.
 *
 * @module domains/health/read-scheduled-work-state
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { consoleLogger } from "../../shared/types";
import { JobsRepository } from "../jobs/jobs-repository";
import { MetaService } from "../meta/services/meta-service";
import { ReleasesRepository } from "../releases/releases-repository";

import {
  SCHEDULED_WORK_LATE_AFTER_MS,
  scheduledWorkState,
  type ScheduledWorkRunMode,
  type ScheduledWorkState,
} from "./scheduled-work-state";
import {
  JOBS_LAST_PASS_STARTED_AT_KEY,
  SITE_FIRST_STARTED_AT_KEY,
  storedInstant,
} from "./scheduled-work-times";

/**
 * The run mode of this process: `development` under `next dev`, which runs
 * with `NODE_ENV=development`, and `production` otherwise.
 *
 * Compared with `development` exactly, as the route handler's own
 * development-server check compares it, rather than read as "not
 * production": a server started without `NODE_ENV` set, or a test run, is not
 * `next dev`, and a site that never runs its jobs there must still be told.
 * Read at the call, so a test that switches it sees each switch.
 */
function currentScheduledWorkRunMode(): ScheduledWorkRunMode {
  return process.env.NODE_ENV === "development" ? "development" : "production";
}

/** What a caller may fix for one read: the moment, and the run mode. */
export interface ReadScheduledWorkStateOptions {
  /** The moment the answer is for; now by default. */
  now?: Date;
  /** The run mode; this process's by default. */
  runMode?: ScheduledWorkRunMode;
}

/**
 * Whether scheduled work is late, not running, or fine, as the database
 * says now. Throws when the database cannot be read: no answer is not "fine".
 */
export async function readScheduledWorkState(
  adapter: DrizzleAdapter,
  options: ReadScheduledWorkStateOptions = {}
): Promise<ScheduledWorkState> {
  const now = options.now ?? new Date();
  const meta = new MetaService(adapter, consoleLogger);
  const lateSince = new Date(now.getTime() - SCHEDULED_WORK_LATE_AFTER_MS);

  const [lastPass, firstStart, dueJobs, overdueReleases] = await Promise.all([
    meta.get(JOBS_LAST_PASS_STARTED_AT_KEY),
    meta.get(SITE_FIRST_STARTED_AT_KEY),
    // The rule asks only whether any job is that late, so one row answers
    // it and the read stops there. Only jobs created by then count: a job
    // with no schedule is due from its creation, so one queued a moment ago
    // would otherwise read as due 15 minutes ago too.
    new JobsRepository(adapter).findDue({
      now: lateSince,
      createdBy: lateSince,
      limit: 1,
    }),
    new ReleasesRepository(adapter).countReleases({
      tab: "attention",
      reason: "overdue",
      now,
    }),
  ]);

  return scheduledWorkState({
    lastPassStartedAt: storedInstant(lastPass),
    firstStartedAt: storedInstant(firstStart),
    now,
    runMode: options.runMode ?? currentScheduledWorkRunMode(),
    jobsDueOverLateWindow: dueJobs.length,
    overdueReleases,
  });
}
