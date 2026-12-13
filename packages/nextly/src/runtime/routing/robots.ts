/**
 * `nextlyRobots` — build the default export for a Next `app/robots.ts` that
 * disallows the framework paths (`/admin`, `/api`) and points crawlers at the
 * sitemap. The `next` import is type-only.
 *
 * Off production (a `local` or `staging` site) it disallows everything for
 * every crawler instead, and names no sitemap. Which one is decided when the
 * file is asked for, never when the site is built: one build is served as
 * staging and as production.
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
 * asked for (so Next.js does not build it ahead), by the site's environment:
 * the rules below on production, and everything disallowed for every crawler
 * anywhere else, whatever the options say.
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
    if (deploySearchDefault() !== "normal") {
      // Not production: every crawler is kept out of everything, and no
      // sitemap is named.
      return { rules: { userAgent: "*", disallow: "/" } };
    }
    return {
      rules: {
        userAgent: options.userAgent ?? "*",
        ...(options.allow && options.allow.length > 0
          ? { allow: options.allow }
          : {}),
        disallow,
      },
      ...(options.sitemap ? { sitemap: options.sitemap } : {}),
      ...(options.host ? { host: options.host } : {}),
    };
  };
}
