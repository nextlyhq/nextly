/**
 * The four roles a running site can have, and where its role came from.
 *
 * - `local`: the database is on this machine, for development;
 * - `preview`: one per pull request, short-lived;
 * - `staging`: a long-lived copy of production, for testing and preparing
 *   content;
 * - `production`: the real site.
 *
 * The role is not the run mode. `next dev` and `next start` keep deciding what
 * they decide (the Schema Builder, build output, caching); the role decides
 * what the site sends and how it asks. A staging site runs in production mode.
 *
 * @module domains/environments/role/roles
 * @experimental
 */

/** Every role, in the order the docs and messages list them. */
export const SITE_ROLES = [
  "local",
  "preview",
  "staging",
  "production",
] as const;

/** One of the four roles. @experimental */
export type SiteRole = (typeof SITE_ROLES)[number];

/**
 * Where a site's role came from: `NEXTLY_SITE_ROLE` (`config`), the host's
 * own signal (`host`), or where the database is (`database-location`).
 *
 * @experimental
 */
export type RoleSource = "config" | "host" | "database-location";

/** Whether `value` names one of the four roles, exactly as written. */
export function isSiteRole(value: unknown): value is SiteRole {
  return (SITE_ROLES as readonly unknown[]).includes(value);
}
