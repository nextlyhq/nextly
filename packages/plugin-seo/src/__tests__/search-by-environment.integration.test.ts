/**
 * What search engines are told by a site's environment with the SEO plugin
 * installed, on a site started on a real database, on every configured
 * dialect. Every deploy names the address the requests reach as a production
 * address (`NEXTLY_PRODUCTION_ADDRESSES`), so a site that isn't production is
 * seen kept out even there:
 *
 * - through the site's Proxy, a page, the home page and the robots file carry
 *   `X-Robots-Tag: noindex` on local and staging (a Vercel preview included),
 *   and nothing on production, and the SEO plugin's own guard says the same
 *   on its own. The Proxy answers before Next.js serves a page, built ahead
 *   or not; a page served from its prerendered store is
 *   `e2e/tests/production/environment-search.spec.ts`'s, on a production
 *   build;
 * - the plugin's robots file keeps crawlers reading every page in every
 *   environment (no `Disallow: /` for every crawler), so they read the
 *   `noindex`, and names the sitemap wherever one is served (not on staging);
 * - the plugin's sitemap answers not found on staging, and lists the
 *   published posts on local and production;
 * - and the plugin reads the environment and the production addresses from
 *   core, which decided them for the started site.
 *
 * The same without any plugin is core's
 * `runtime/__tests__/search-by-environment.integration.test.ts`.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { NextResponse } from "next/server";
import { defineCollection, text, type SanitizedNextlyConfig } from "nextly";
import { createDynamicHandlers, createNextlyProxy } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lastCatchUp } from "../address-record/catch-up";
import { keptSeoContext } from "../not-found/report";
import { seoPlugin } from "../plugin";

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

/** A root file, as the site's rewrite reaches the API handler with it. */
async function rootFile(file: string) {
  const response = await createDynamicHandlers().GET(
    new Request(`${SITE}/admin/api/${file}`),
    { params: Promise.resolve({ params: [file] }) }
  );
  return { status: response.status, body: await response.text() };
}

describe.each(getConfiguredTestDialects())(
  "search by environment with the SEO plugin (%s)",
  (dialect: TestDialect) => {
    describe.each(DEPLOYS)("on $name", ({ env, is }) => {
      let plugin: PluginDefinition;

      /**
       * A site started as `env` says, its production address the one every
       * request reaches, with the SEO plugin and two published posts.
       */
      async function startSite() {
        for (const [name, value] of Object.entries(env)) {
          vi.stubEnv(name, value);
        }
        if (!("VERCEL_ENV" in env)) vi.stubEnv("VERCEL_ENV", undefined);
        vi.stubEnv("NEXTLY_PRODUCTION_ADDRESSES", SITE);
        plugin = seoPlugin({ collections: ["posts"], baseUrl: SITE });
        current = await createTestNextly({
          dialect,
          plugins: [plugin],
          collections: [
            defineCollection({
              slug: "posts",
              status: true,
              access: { read: () => true },
              fields: [text({ name: "title" }), text({ name: "slug" })],
              publicAddress: "/posts/{slug}",
            }),
          ],
        });
        for (const slug of ["first", "second"]) {
          await current.nextly.create({
            collection: "posts",
            data: { title: slug, slug, status: "published" },
          });
        }
        await lastCatchUp();
        const seo = keptSeoContext();
        if (seo === undefined) throw new Error("the SEO plugin never started");
        return seo;
      }

      it(`is ${is} to the plugin, which keeps it out of search through the Proxy everywhere but on production`, async () => {
        const seo = await startSite();
        // What core decided for the started site is what the plugin reads.
        expect((await seo.site.read()).environment).toBe(is);
        expect(seo.site.productionAddresses).toEqual([SITE]);
        const keptOut = is !== "production";

        // The Proxy as an app wires it, on the Nextly the test started.
        const proxy = createNextlyProxy({} as SanitizedNextlyConfig, {
          start: async () => undefined,
          next: () => init => NextResponse.next(init),
        });
        const told = [];
        for (const path of ADDRESSES) {
          const response = await proxy(new Request(`${SITE}${path}`));
          told.push(response?.headers.get("x-robots-tag") ?? null);
        }
        expect(told).toEqual(ADDRESSES.map(() => (keptOut ? "noindex" : null)));

        // The plugin's own guard, asked on its own: the request reaches a
        // production address, so only the environment keeps it out.
        const guard = plugin.contributes?.proxy?.find(
          handler => handler.name === "staging-guard"
        );
        if (guard === undefined) throw new Error("no staging guard");
        expect(
          await guard.handle(new Request(`${SITE}/posts/first`), seo)
        ).toEqual(
          keptOut ? { headers: { "X-Robots-Tag": "noindex" } } : undefined
        );
      });

      it("serves a crawlable robots file, and the sitemap everywhere but on staging", async () => {
        await startSite();
        const served = is !== "staging";

        const robots = await rootFile("robots.txt");
        expect(robots.status).toBe(200);
        // The group every crawler reads lets it reach the pages, so a
        // staging page's noindex is read rather than never fetched.
        const everyCrawler = robots.body
          .split("\n\n")
          .find(group => group.startsWith("User-agent: *"));
        expect(everyCrawler?.split("\n")).toContain("Allow: /");
        expect(everyCrawler?.split("\n")).not.toContain("Disallow: /");
        if (served) {
          expect(robots.body).toContain(`Sitemap: ${SITE}/sitemap.xml`);
        } else {
          expect(robots.body).not.toContain("Sitemap:");
        }

        const sitemap = await rootFile("sitemap.xml");
        if (served) {
          expect(sitemap.status).toBe(200);
          expect(
            [...sitemap.body.matchAll(/<loc>([^<]*)<\/loc>/g)]
              .map(match => match[1])
              .sort()
          ).toEqual([`${SITE}/posts/first`, `${SITE}/posts/second`]);
        } else {
          expect(sitemap.status).toBe(404);
          expect(sitemap.body).not.toContain("<urlset");
        }
      });
    });
  }
);
