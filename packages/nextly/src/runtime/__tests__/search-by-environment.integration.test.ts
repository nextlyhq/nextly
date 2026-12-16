/**
 * What search engines are told by a site's environment, on a site started on
 * a real database, on every configured dialect, with no plugin:
 *
 * - through the site's Proxy, a page, the home page and the robots file carry
 *   `X-Robots-Tag: noindex` on local and staging (a Vercel preview included),
 *   and nothing on production. The Proxy answers before Next.js serves a page,
 *   built ahead or not; a page served from its prerendered store is
 *   `e2e/tests/production/environment-search.spec.ts`'s, on a production
 *   build;
 * - the robots file core builds keeps the same rules in every environment,
 *   so a crawler reaches the pages and reads their `noindex`, and names the
 *   sitemap wherever one is served (not on staging);
 * - core's sitemap answers not found on staging, without reading the
 *   database, and lists the published posts the database holds on local and
 *   production;
 * - and every one of those agrees with the environment the site's environment
 *   service decided on its database, so a request the Proxy answers without
 *   Nextly and the site itself never disagree.
 *
 * The Proxy runs with Next.js's own `NextResponse`, and its start never
 * finishes: the environment is the deploy's, read without Nextly.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createRequire } from "node:module";

import { NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import { defineCollection, text } from "../../config";
import { currentSiteEnvironment } from "../../domains/environments/current";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createNextlyProxy, type NextlyProxyDeps } from "../proxy";
import { nextlyRobots } from "../routing/robots";
import { nextlySitemap } from "../routing/sitemap";

const require = createRequire(import.meta.url);
const { isHTTPAccessFallbackError, getAccessFallbackHTTPStatus } =
  require("next/dist/client/components/http-access-fallback/http-access-fallback") as {
    isHTTPAccessFallbackError: (error: unknown) => boolean;
    getAccessFallbackHTTPStatus: (error: unknown) => number;
  };

// Prefixed for this file: on PostgreSQL and MySQL the tables outlive a run.
const POSTS = "sbe_posts";
const SITE = "https://harbor.example";

/** The deploys each environment is read from, and the environment each gives. */
const DEPLOYS = [
  { name: "NEXTLY_ENV=local", env: { NEXTLY_ENV: "local" }, is: "local" },
  {
    name: "NEXTLY_ENV=staging",
    env: { NEXTLY_ENV: "staging" },
    is: "staging",
  },
  // `NEXTLY_ENV` empty, which the rule reads as not set (the harness gives
  // production only where it is unset), so the host's signal decides.
  {
    name: "a Vercel preview deployment",
    env: { NEXTLY_ENV: "", VERCEL_ENV: "preview" },
    is: "staging",
  },
  {
    name: "NEXTLY_ENV=production",
    env: { NEXTLY_ENV: "production" },
    is: "production",
  },
] as const;

/** The addresses asked through the Proxy: a page, the home page, the robots file. */
const ADDRESSES = ["/posts/first", "/", "/robots.txt"] as const;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/** The HTTP status Next.js answers `answer`'s rejection with, or none where it resolved. */
async function statusOf(answer: Promise<unknown>): Promise<number | null> {
  try {
    await answer;
    return null;
  } catch (error) {
    if (!isHTTPAccessFallbackError(error)) throw error;
    return getAccessFallbackHTTPStatus(error);
  }
}

describe.each(getConfiguredTestDialects())(
  "search by environment (%s)",
  (dialect: TestDialect) => {
    describe.each(DEPLOYS)("on $name", ({ env, is }) => {
      /** A site started as `env` says, holding two published posts. */
      async function startSite(): Promise<TestNextly> {
        for (const [name, value] of Object.entries(env)) {
          vi.stubEnv(name, value);
        }
        if (!("VERCEL_ENV" in env)) vi.stubEnv("VERCEL_ENV", undefined);
        current = await createTestNextly({
          dialect,
          collections: [
            defineCollection({
              slug: POSTS,
              fields: [text({ name: "title" }), text({ name: "slug" })],
            }),
          ],
        });
        for (const slug of ["first", "second"]) {
          await current.nextly.create({
            collection: POSTS,
            data: { title: slug, slug },
          });
        }
        return current;
      }

      it(`is ${is}, by the site's environment service and by the Proxy`, async () => {
        await startSite();
        const site = await currentSiteEnvironment();
        expect(site.environment).toBe(is);

        // A start that never finishes: the Proxy answers without Nextly, as
        // it does in a serverless function of its own before any start.
        const deps: NextlyProxyDeps = {
          next: () => init => NextResponse.next(init),
          start: () => new Promise<never>(() => {}),
        };
        const proxy = createNextlyProxy(
          { plugins: [] } as unknown as SanitizedNextlyConfig,
          deps
        );
        const told = [];
        for (const path of ADDRESSES) {
          const response = await proxy(new Request(`${SITE}${path}`));
          told.push(response?.headers.get("x-robots-tag") ?? null);
        }

        const keptOut = site.defaults.search !== "normal";
        expect(keptOut).toBe(is !== "production");
        expect(told).toEqual(ADDRESSES.map(() => (keptOut ? "noindex" : null)));
      });

      it("builds the robots file crawlable in every environment, naming the sitemap where one is served", async () => {
        await startSite();
        const site = await currentSiteEnvironment();

        const robots = await nextlyRobots({ sitemap: `${SITE}/sitemap.xml` })();

        // The same rules everywhere: a crawler reaches a staging site's pages
        // and reads their noindex.
        expect(robots.rules).toEqual({
          userAgent: "*",
          disallow: [
            "/admin/",
            "/admin$",
            "/admin?",
            "/api/",
            "/api$",
            "/api?",
          ],
        });
        if (site.defaults.search === "noindex-no-sitemap") {
          expect(robots).not.toHaveProperty("sitemap");
        } else {
          expect(robots.sitemap).toBe(`${SITE}/sitemap.xml`);
        }
      });

      it("serves the sitemap from the database, or not at all on staging", async () => {
        const t = await startSite();
        const site = await currentSiteEnvironment();
        const read = vi.fn(async () => {
          const posts = await t.nextly.find({ collection: POSTS });
          return posts.items.map(post => ({
            url: `${SITE}/posts/${String((post as { slug?: unknown }).slug)}`,
          }));
        });

        const answer = nextlySitemap({ entries: read })();

        if (site.defaults.search === "noindex-no-sitemap") {
          expect(await statusOf(answer)).toBe(404);
          expect(read).not.toHaveBeenCalled();
        } else {
          expect((await answer).map(entry => entry.url).sort()).toEqual([
            `${SITE}/posts/first`,
            `${SITE}/posts/second`,
          ]);
        }
        expect(site.defaults.search === "noindex-no-sitemap").toBe(
          is === "staging"
        );
      });
    });
  }
);
