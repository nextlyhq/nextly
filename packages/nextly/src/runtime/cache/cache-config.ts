/**
 * The site's cache settings (`cache` in the Nextly config), checked once
 * where the config is sanitized, so the handlers read only values they can
 * use.
 *
 * @module runtime/cache/cache-config
 */
import { NextlyError } from "../../errors/nextly-error";

/** How long a `use cache` read waits for a fill under way when the site sets nothing. */
export const DEFAULT_FILL_WAIT_MS = 1_000;

/** The longest wait a site may set: past it a read would hang a page rather than wait. */
export const MAX_FILL_WAIT_MS = 60_000;

/** The site's cache settings, as written in the Nextly config. */
export interface CacheConfig {
  /**
   * How long, in milliseconds, a `use cache` read waits for another request's
   * fill of the same key before it answers a miss and its caller renders the
   * value itself. A fill still under way then stops counting as under way, so
   * a later read does not wait on it. A whole number from 0, which never
   * waits, to 60,000.
   *
   * @default 1000
   */
  fillWaitMs?: number;
}

/** The site's cache settings, with defaults applied. */
export interface SanitizedCacheConfig {
  fillWaitMs: number;
}

/**
 * `cache`, checked: `fillWaitMs` a whole number from 0 to
 * {@link MAX_FILL_WAIT_MS}, or absent for the default. Anything else would
 * leave a read's wait undefined: a negative or non-integer value, or `NaN`,
 * times out at once or never, and is refused at boot rather than at a read.
 *
 * @throws {NextlyError} `VALIDATION_ERROR` naming the setting otherwise
 */
export function sanitizeCacheConfig(
  cache: CacheConfig | undefined
): SanitizedCacheConfig {
  const value = cache?.fillWaitMs;
  if (value === undefined) return { fillWaitMs: DEFAULT_FILL_WAIT_MS };
  if (Number.isSafeInteger(value) && value >= 0 && value <= MAX_FILL_WAIT_MS) {
    return { fillWaitMs: value };
  }
  throw NextlyError.validation({
    errors: [
      {
        path: "cache.fillWaitMs",
        code: "INVALID_VALUE",
        message: `Must be a whole number of milliseconds from 0 to ${MAX_FILL_WAIT_MS}.`,
      },
    ],
  });
}
