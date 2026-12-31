/**
 * Telling someone a limit store sweep failed, without paging anyone for one
 * the next sweep will make up.
 *
 * A sweep removes expired entries; one that fails leaves them for the next,
 * which tries again on its own. Failing because the database was away (a
 * connection cut, a database waking from suspend, a busy pool, a call over its
 * time) is that case, and on a serverless host it is routine: it was logged as
 * a warning on every sweep, 13 times in 12 hours on one site. So it is logged
 * once, at `info`, until a sweep succeeds again. Any other failure is a fault
 * the next sweep will meet too, and stays a warning each time.
 *
 * Shared by every caller that sweeps in the background (the store's own timer,
 * the job runner's pass), so the once is one per process.
 *
 * @module domains/limits/limit-sweep-report
 */
import { isNextlyUnavailable } from "../../errors/unavailable";
import { getNextlyLogger } from "../../observability/logger";

import { limitStoreUnavailableReason } from "./limit-store";

/** Whether a failure the next sweep retries has been logged since the last success. */
let retryLogged = false;

/** A sweep succeeded: the next failure of either kind is told again. */
export function limitSweepSucceeded(): void {
  retryLogged = false;
}

/** Log a sweep that failed, once at `info` for one the next sweep retries. */
export function reportLimitSweepFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (madeUpByTheNextSweep(error)) {
    if (retryLogged) return;
    retryLogged = true;
    getNextlyLogger().info({
      kind: "limit-store-sweep-failed",
      message,
      retry: "the next sweep",
    });
    return;
  }
  getNextlyLogger().warn({ kind: "limit-store-sweep-failed", message });
}

/**
 * Whether the database was away rather than the sweep at fault. A store call
 * over its time is. A store's "unreachable" answer wraps whatever the sweep
 * met, so its cause is what decides; anything the store did not wrap is read
 * as it is.
 */
function madeUpByTheNextSweep(error: unknown): boolean {
  const reason = limitStoreUnavailableReason(error);
  if (reason === "timeout") return true;
  const met =
    reason === "unreachable" &&
    error instanceof Error &&
    error.cause !== undefined
      ? error.cause
      : error;
  return isNextlyUnavailable(met);
}

/**
 * Sweep `store` in the background of other work (the job runner's pass), the
 * failure reported as above rather than thrown: housekeeping must never fail
 * the work it rides along with.
 */
export async function sweepAndReport(store: {
  sweep(): Promise<number>;
}): Promise<void> {
  try {
    await store.sweep();
    limitSweepSucceeded();
  } catch (error) {
    reportLimitSweepFailure(error);
  }
}
