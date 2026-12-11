/**
 * Where a request hands the site's usage data its turn: after its response.
 *
 * `offerSiteUsage` is called by the REST routes for every request, and by
 * setup once the first administrator is made. It only notes what was asked
 * and registers a run with Next's `after()`, which starts once the response
 * has been sent, so no request waits on usage data. Outside a request scope
 * (no `after()`, or one that refuses), the run is started on a timer of its
 * own instead, detached from the request. It never throws and reads nothing.
 *
 * One run at a time in this process. Asks that arrive while one runs are
 * merged and taken by it when it finishes, so a burst of requests makes one
 * more run, not one each. What the first administrator answered is held here,
 * in memory, until that run takes it, and is never written anywhere.
 *
 * The run itself, and everything it loads, is imported only when it starts,
 * so the request handler's own module graph carries only this file.
 *
 * @module domains/usage-data/after-response
 * @experimental
 */

import { siteTestRun } from "@nextlyhq/telemetry/ci";

import { loadNextModule, requireNextApi } from "../../runtime/next-api";

import { siteSendsUsageData } from "./notice-version";
import type { SiteUsageAsk } from "./site-sends";

/** Next.js `after()`: runs a callback once the response is finished. */
type AfterFn = (callback: () => void | Promise<void>) => void;

/** How a run is started once the response is on its way. */
export type ScheduleRun = (run: () => Promise<void>) => void;

/**
 * The asks not yet taken by a run, whether one is running, and a first
 * administrator whose run failed, kept for the next request's run.
 */
interface Pending {
  ask: SiteUsageAsk | null;
  running: boolean;
  retained: SiteUsageAsk["firstAdmin"];
}

// On `globalThis`: a Next.js server holds several copies of a module, and
// they must share one queue. The `_v1` is raised with any change to its shape.
const globalForOffer = globalThis as unknown as {
  __nextly_siteUsageOffer_v1?: Pending;
};

function pending(): Pending {
  globalForOffer.__nextly_siteUsageOffer_v1 ??= {
    ask: null,
    running: false,
    retained: undefined,
  };
  return globalForOffer.__nextly_siteUsageOffer_v1;
}

/** Two asks as one: either's change, and the first administrator's answer. */
function merged(a: SiteUsageAsk | null, b: SiteUsageAsk): SiteUsageAsk {
  const firstAdmin = b.firstAdmin ?? a?.firstAdmin;
  return {
    mutating: (a?.mutating ?? false) || b.mutating,
    ...(firstAdmin ? { firstAdmin } : {}),
  };
}

/** Next's `after()`, or null where Next.js is not installed. */
function loadAfter(): AfterFn | null {
  const mod = loadNextModule("next/server");
  return mod ? requireNextApi<AfterFn>(mod, "next/server", "after") : null;
}

/**
 * Start `run` after the response: through `after()` in a request, else on a
 * detached timer that never keeps the process alive.
 */
const afterResponse: ScheduleRun = run => {
  try {
    const after = loadAfter();
    if (after) {
      after(run);
      return;
    }
  } catch {
    // `after()` refuses outside a request scope: detached below.
  }
  const timer = setTimeout(() => void run(), 0);
  timer.unref?.();
};

/**
 * Take every ask in turn until none is left. Its failure is its own: the
 * response has gone, and a run that fails is tried again by the next request.
 * A first administrator's answer a failed run carried is kept for that next
 * run, not tried again in this one; the milestone's record keeps it from
 * being sent twice should the failure have come after it was recorded.
 */
async function runPending(
  runOne: (ask: SiteUsageAsk) => Promise<void>
): Promise<void> {
  const state = pending();
  if (state.running) return;
  state.running = true;
  try {
    while (state.ask !== null) {
      const ask = state.ask;
      state.ask = null;
      try {
        await runOne(ask);
      } catch {
        // Nothing is said about usage data, and nothing waits on it.
        if (ask.firstAdmin) state.retained = ask.firstAdmin;
      }
    }
  } finally {
    state.running = false;
  }
}

/** The site's own run, loaded when it starts. */
async function siteRun(ask: SiteUsageAsk): Promise<void> {
  const { runSiteUsage } = await import("./site-sends-run");
  await runSiteUsage(ask);
}

/**
 * Note what a request asks of the site's usage data, and run it after the
 * response. Synchronous, and never throws: a request's answer is never
 * changed by usage data.
 *
 * @experimental
 */
export function offerSiteUsage(
  ask: SiteUsageAsk,
  options: {
    /** For tests: how the run is started. */
    schedule?: ScheduleRun;
    /** For tests: the run itself. */
    run?: (ask: SiteUsageAsk) => Promise<void>;
    /** For tests: the server's environment, `process.env` by default. */
    env?: Readonly<Record<string, string | undefined>>;
  } = {}
): void {
  try {
    if (!siteSendsUsageData()) return;
    // A test run's site sends nothing and records nothing, so nothing is
    // scheduled at all: a run started on a timer could outlive the test that
    // made the request and load modules after its environment is gone.
    if (siteTestRun(options.env ?? process.env) !== null) return;
    // Noted only once this request's response has gone, so a run already
    // going for another request never takes an ask whose response is still
    // being made.
    (options.schedule ?? afterResponse)(() => {
      const state = pending();
      const retained = state.retained;
      state.retained = undefined;
      state.ask = merged(
        state.ask,
        retained && !ask.firstAdmin ? { ...ask, firstAdmin: retained } : ask
      );
      return runPending(options.run ?? siteRun);
    });
  } catch {
    // Never into the request.
  }
}

/** For tests: forget what is pending. */
export function resetSiteUsageOffer(): void {
  globalForOffer.__nextly_siteUsageOffer_v1 = {
    ask: null,
    running: false,
    retained: undefined,
  };
}
