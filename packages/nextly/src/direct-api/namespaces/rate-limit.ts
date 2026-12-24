/**
 * Direct API `nextly.rateLimit.*`: housekeeping of the store limits count in.
 *
 * A site that sets `rateLimit.sweep: "app"` runs no sweep timer, since a host
 * that freezes an instance between requests never fires one, and calls this
 * instead: from a scheduled task, or a request's after-response work.
 *
 * @module direct-api/namespaces/rate-limit
 */
import { container } from "../../di/container";
import type { LimitStore } from "../../domains/limits/limit-store";

export interface RateLimitNamespace {
  /**
   * Remove the limit store's expired entries now, and answer how many went.
   * Whatever `rateLimit.sweep` says, this sweeps; a failure is thrown.
   *
   * @experimental
   */
  sweep(): Promise<number>;
}

export function createRateLimitNamespace(): RateLimitNamespace {
  return {
    sweep: () => container.get<LimitStore>("limitStore").sweep(),
  };
}
