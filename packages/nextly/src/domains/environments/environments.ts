/**
 * The three environments a running site can be in, and where its environment
 * came from.
 *
 * - `local`: the database is on this machine, for development;
 * - `staging`: a copy of production for testing and preparing content, a
 *   host's preview deployments included;
 * - `production`: the live site.
 *
 * The environment is not the run mode. `next dev` and `next start` keep
 * deciding what they decide (the Schema Builder, build output, caching); the
 * environment decides what the site sends and how it asks. A staging site runs
 * in production mode.
 *
 * @module domains/environments/environments
 * @experimental
 */

/** Every environment, in the order the docs and messages list them. */
export const SITE_ENVIRONMENTS = ["local", "staging", "production"] as const;

/** One of the three environments. @experimental */
export type SiteEnvironment = (typeof SITE_ENVIRONMENTS)[number];

/**
 * Where a site's environment came from: `NEXTLY_ENV` (`config`), the host's
 * own signal (`host`), or where the database is (`database-location`).
 *
 * @experimental
 */
export type EnvironmentSource = "config" | "host" | "database-location";

/** Whether `value` names one of the three environments, exactly as written. */
export function isSiteEnvironment(value: unknown): value is SiteEnvironment {
  return (SITE_ENVIRONMENTS as readonly unknown[]).includes(value);
}
