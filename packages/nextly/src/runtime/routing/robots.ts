/**
 * `nextlyRobots` — build the default export for a Next `app/robots.ts` that
 * disallows the framework paths (`/admin`, `/api`) and points crawlers at the
 * sitemap. The `next` import is type-only.
 *
 * Its rules are the same in every environment. A site that isn't production
 * is kept out of search by `noindex` (the site's Proxy sends it), never by a
 * robots.txt that blocks its pages: a crawler blocked from a page never reads
 * its `noindex`, and can still list the address when other pages link to it.
 * Only the sitemap line follows the environment: a staging site serves no
 * sitemap, so its robots.txt names none. That is decided when the file is
 * asked for, never when the site is built: one build is served as staging and
 * as production.
 *
 * @module runtime/routing/robots
 */
import type { MetadataRoute } from "next";

import { deploySearchDefault } from "../../domains/environments/deploy";
import { FRAMEWORK_CRAWL_EXCLUSIONS } from "../../shared/crawl-exclusions";

import { deferToRequest } from "./defer-to-request";

/** Options for {@link nextlyRobots}. */
export interface NextlyRobotsOptions {
  /** Absolute sitemap URL(s) to advertise (e.g. `"https://example.com/sitemap.xml"`). */
  sitemap?: string | string[];
  /** User-agent the rule applies to (default `"*"`). */
  userAgent?: string;
  /** Extra disallowed paths, merged with the defaults (`/admin`, `/api`). */
  disallow?: string[];
  /** Allowed paths (takes precedence over a broader disallow). */
  allow?: string[];
  /** Preferred host for canonicalization. */
  host?: string;
}

/**
 * Create the `app/robots.ts` default export. It answers when robots.txt is
 * asked for (so Next.js does not build it ahead): the rules below in every
 * environment, with the sitemap named wherever the site serves one.
 *
 * @example
 * ```ts
 * // app/robots.ts
 * import { nextlyRobots } from "nextly/runtime";
 * export default nextlyRobots({ sitemap: "https://example.com/sitemap.xml" });
 * ```
 */
export function nextlyRobots(
  options: NextlyRobotsOptions = {}
): () => Promise<MetadataRoute.Robots> {
  // Keep the admin panel and API out of the index, by the one list every
  // robots.txt of a Nextly site reads; a caller can disallow more.
  const disallow = [
    ...new Set([...FRAMEWORK_CRAWL_EXCLUSIONS, ...(options.disallow ?? [])]),
  ];
  return async () => {
    // At the request, not at the build: the environment is the server's.
    await deferToRequest();
    // A staging site answers its sitemap not found (`nextlySitemap`), so its
    // robots.txt points crawlers at none.
    const sitemap =
      options.sitemap && deploySearchDefault() !== "noindex-no-sitemap"
        ? { sitemap: options.sitemap }
        : {};
    return {
      rules: {
        userAgent: options.userAgent ?? "*",
        ...(options.allow && options.allow.length > 0
          ? { allow: options.allow }
          : {}),
        disallow,
      },
      ...sitemap,
      ...(options.host ? { host: options.host } : {}),
    };
  };
}
