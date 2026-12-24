/**
 * What `rateLimit.store` selects.
 *
 * The setting takes `"memory"` (the default), `"database"`, an app's own
 * store of the {@link LimitStore} contract, or, as before, an app's store of
 * the earlier {@link RateLimitStore} contract. A store of the earlier contract
 * keeps serving core's own limits, which were built on it; limits built on
 * the newer contract then count in memory, and say so.
 *
 * @module domains/limits/limit-store-setting
 */
import { NextlyError } from "../../errors/nextly-error";
import {
  isRateLimitStore,
  type RateLimitStore,
} from "../../middleware/rate-limit";

import { isLimitStore, type LimitStore } from "./limit-store";

/** What `rateLimit.store` may be set to. */
export type RateLimitStoreSetting =
  | "memory"
  | "database"
  | LimitStore
  | RateLimitStore;

/** The store limits on the newer contract count in. */
export type LimitStoreSelection = "memory" | "database" | LimitStore;

/** What the setting selects, for each contract. */
export interface ResolvedStoreSetting {
  /** The store limits on the newer contract count in. */
  selection: LimitStoreSelection;
  /** An app's store of the earlier contract, for core's own limits. */
  legacy?: RateLimitStore;
}

/**
 * Resolve `rateLimit.store`.
 *
 * @throws {NextlyError} `VALIDATION_ERROR` naming the setting, for a value
 *   that is none of the choices
 */
export function resolveStoreSetting(setting: unknown): ResolvedStoreSetting {
  const legacy = isRateLimitStore(setting) ? setting : undefined;
  if (setting === undefined || setting === "memory") {
    return { selection: "memory" };
  }
  if (setting === "database") return { selection: "database" };
  if (isLimitStore(setting)) return { selection: setting, legacy };
  if (legacy) return { selection: "memory", legacy };
  throw NextlyError.validation({
    errors: [
      {
        path: "rateLimit.store",
        code: "INVALID_VALUE",
        message:
          'Must be "memory", "database", or a store implementing the limit store contract.',
      },
    ],
  });
}

/**
 * The longest `rateLimit.storeTimeoutMs` takes: a minute. Every limited
 * request waits up to this long while its store does not answer, so a longer
 * one would hold requests rather than bound them.
 */
const LONGEST_STORE_TIMEOUT_MS = 60_000;

/** Whether `value` is a store time: a whole number of milliseconds from 1 through a minute. */
export function isStoreTimeout(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= LONGEST_STORE_TIMEOUT_MS
  );
}

/**
 * `rateLimit.storeTimeoutMs`, checked ({@link isStoreTimeout}), or absent for
 * the default.
 *
 * @throws {NextlyError} `VALIDATION_ERROR` naming the setting otherwise
 */
export function resolveStoreTimeoutSetting(
  value: number | undefined
): number | undefined {
  if (value === undefined) return undefined;
  if (isStoreTimeout(value)) return value;
  throw NextlyError.validation({
    errors: [
      {
        path: "rateLimit.storeTimeoutMs",
        code: "INVALID_VALUE",
        message: "Must be a whole number of milliseconds from 1 to 60000.",
      },
    ],
  });
}

/**
 * Who removes the database limit store's expired entries
 * (`rateLimit.sweep`):
 * - `"timer"`, the store's own timer, every five minutes (the default);
 * - `"jobs"`, each pass of the job runner, for a site that runs one: a host
 *   that freezes an instance between requests never fires a timer;
 * - `"app"`, the app itself, through `nextly.rateLimit.sweep()` from a
 *   scheduled task or a request's after-response work.
 *
 * Only the database store sweeps on a timer, so only it is changed by this.
 */
export type LimitStoreSweep = "timer" | "jobs" | "app";

const LIMIT_STORE_SWEEPS: ReadonlySet<string> = new Set([
  "timer",
  "jobs",
  "app",
]);

/** Whether `value` names one of the sweeps. */
function isLimitStoreSweep(value: unknown): value is LimitStoreSweep {
  return typeof value === "string" && LIMIT_STORE_SWEEPS.has(value);
}

/**
 * `rateLimit.sweep`, checked, or `"timer"` when absent, so a site that sets
 * nothing sweeps as it always has.
 *
 * @throws {NextlyError} `VALIDATION_ERROR` naming the setting otherwise
 */
export function resolveSweepSetting(value: unknown): LimitStoreSweep {
  if (value === undefined) return "timer";
  if (isLimitStoreSweep(value)) return value;
  throw NextlyError.validation({
    errors: [
      {
        path: "rateLimit.sweep",
        code: "INVALID_VALUE",
        message: 'Must be "timer", "jobs" or "app".',
      },
    ],
  });
}
