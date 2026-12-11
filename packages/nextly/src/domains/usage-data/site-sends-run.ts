/**
 * The site's own run after a response: `sendSiteUsage` given the running
 * site's services, its environment service and held gate, and this process's
 * note of what is left to do, so a request that owes nothing costs nothing.
 *
 * The note, per database adapter:
 * - today's summary is done here once this server has sent it or found it
 *   claimed, so later requests today read nothing;
 * - the milestones, once all are settled, are never asked about again;
 * - a site found not sharing is asked again after a request that could have
 *   changed something (the switch is changed by one), or after a few minutes.
 *
 * @module domains/usage-data/site-sends-run
 * @experimental
 */

import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";
import { siteTestRun } from "@nextlyhq/telemetry";

import { getDialectTables } from "../../database/index";
import { getService } from "../../di/service-access";
import { getCoreVersion } from "../../plugins/core-version";

import {
  sendSiteUsage,
  type SiteUsageAsk,
  type SiteUsageProgress,
} from "./site-sends";
import { summaryDay } from "./summary";

/** What this process knows is left to do for one database. */
export interface SiteUsageNote {
  /** The day whose summary needs nothing more from this server. */
  summaryDoneOn: string | null;
  milestonesSettled: boolean;
  /** Until when a site found not sharing is not asked again by a mere read. */
  quietUntil: number;
}

/** How long a site found not sharing is left alone between reads. */
const QUIET_MS = 10 * 60 * 1000;

const globalForNotes = globalThis as unknown as {
  __nextly_siteUsageNotes_v1?: WeakMap<object, SiteUsageNote>;
};

function noteFor(adapter: object): SiteUsageNote {
  globalForNotes.__nextly_siteUsageNotes_v1 ??= new WeakMap();
  const notes = globalForNotes.__nextly_siteUsageNotes_v1;
  let note = notes.get(adapter);
  if (note === undefined) {
    note = { summaryDoneOn: null, milestonesSettled: false, quietUntil: 0 };
    notes.set(adapter, note);
  }
  return note;
}

/**
 * Whether a request asking `ask` at `now` gives the run anything to do, by
 * this process's note: the first administrator always; else a summary not
 * yet done today, unless the site was found not sharing a moment ago and the
 * request changed nothing; else milestones not yet settled, after a request
 * that could have passed one.
 *
 * @experimental
 */
export function runOwed(
  note: SiteUsageNote,
  ask: SiteUsageAsk,
  now: Date
): boolean {
  if (ask.firstAdmin !== undefined) return true;
  const summaryLeft =
    note.summaryDoneOn !== summaryDay(now) &&
    (ask.mutating || now.getTime() >= note.quietUntil);
  return summaryLeft || (ask.mutating && !note.milestonesSettled);
}

/**
 * The note after a run at `now` found `progress`.
 *
 * @experimental
 */
export function noteAfter(
  note: SiteUsageNote,
  progress: SiteUsageProgress,
  now: Date
): SiteUsageNote {
  return {
    summaryDoneOn: progress.summaryDone ? summaryDay(now) : note.summaryDoneOn,
    milestonesSettled: progress.milestonesSettled,
    quietUntil: progress.sharing ? 0 : now.getTime() + QUIET_MS,
  };
}

/**
 * Run the site's usage data for one ask, with the running site's own
 * services. Nothing in a test run or in `next build`, before any service is
 * touched.
 *
 * @experimental
 */
export async function runSiteUsage(ask: SiteUsageAsk): Promise<void> {
  const env = process.env;
  if (siteTestRun(env) !== null || isNextBuildPhase()) return;
  const adapter = getService("adapter");
  const note = noteFor(adapter);
  const now = new Date();
  if (!runOwed(note, ask, now)) return;

  const [
    { administratorExists },
    { currentSiteEnvironment },
    { siteHeldGate },
    { readSiteCounts, configuredPluginNames },
  ] = await Promise.all([
    import("../users/services/administrator-known"),
    import("../environments/current"),
    import("../environments/held/gate"),
    import("./site-facts"),
  ]);
  let progress: SiteUsageProgress | null;
  try {
    progress = await sendSiteUsage(
      {
        meta: getService("metaService"),
        env,
        now: () => now,
        nextlyVersion: getCoreVersion(),
        database: adapter.dialect,
        hasAdministrator: () =>
          administratorExists(adapter, getDialectTables(adapter.dialect)),
        held: () => siteHeldGate.now(),
        environment: async () => (await currentSiteEnvironment()).environment,
        counts: () => readSiteCounts(adapter),
        plugins: () => configuredPluginNames(getService("config").plugins),
      },
      ask
    );
  } catch (error) {
    // A run that failed (a count the database refused) is tried again after
    // a request that could change something, or a few minutes on: not after
    // every read, each failing the same way.
    note.quietUntil = now.getTime() + QUIET_MS;
    throw error;
  }
  if (progress !== null) Object.assign(note, noteAfter(note, progress, now));
}
