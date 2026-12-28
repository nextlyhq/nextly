/**
 * Pages built in code a site states in the plugin's `codeAddresses`, on
 * every configured dialect:
 *
 * - a route with no `generateStaticParams`, whose pages render on demand,
 *   is listed in the sitemap from the params the site states, without any
 *   of its pages having rendered, and params missing a part list nothing;
 * - a route whose pages the build prerendered from `generateStaticParams`,
 *   not wrapped in `seoStaticParams`, is listed from the params the site
 *   states too, without its pages' heads read through `seoMetadata`;
 * - a page built in code is copied from the Markdown the site states for
 *   its route, with the plugin's front matter, and never rendered to make
 *   it, whether the build or the options named the page.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { lastCatchUp } from "../../address-record/catch-up";
import { seoPlugin } from "../../plugin";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";
import { servedSite } from "../../outputs/__tests__/served-site";
import { seoMetadata } from "../metadata";

const SITE = "https://acme.example";

/**
 * A production build of a site whose product pages render on demand, with
 * no `generateStaticParams`, and whose docs the build rendered; shipped
 * without its prerender manifest.
 */
const BUILD = mkdtempSync(join(tmpdir(), "seo-stated-"));
mkdirSync(join(BUILD, "server"), { recursive: true });
writeFileSync(
  join(BUILD, "server/app-paths-manifest.json"),
  JSON.stringify({
    "/(site)/products/[slug]/page": "app/(site)/products/[slug]/page.js",
    "/docs/[[...slug]]/page": "app/docs/[[...slug]]/page.js",
    "/guides/[topic]/page": "app/guides/[topic]/page.js",
  })
);
writeFileSync(join(BUILD, "BUILD_ID"), "stated-build\n");

/**
 * A production build of a shop whose product route has
 * `generateStaticParams`, not wrapped in `seoStaticParams`: its prerender
 * manifest names the products, as a build shipped whole does.
 */
const PRERENDERED = mkdtempSync(join(tmpdir(), "seo-stated-prerendered-"));
mkdirSync(join(PRERENDERED, "server"), { recursive: true });
writeFileSync(
  join(PRERENDERED, "server/app-paths-manifest.json"),
  JSON.stringify({
    "/(site)/shop/[slug]/page": "app/(site)/shop/[slug]/page.js",
  })
);
writeFileSync(
  join(PRERENDERED, "prerender-manifest.json"),
  JSON.stringify({
    version: 4,
    routes: {
      "/shop/anvil": { srcRoute: "/shop/[slug]" },
      "/shop/rocket-skates": { srcRoute: "/shop/[slug]" },
      "/shop/sold-out": { srcRoute: "/shop/[slug]" },
    },
  })
);
writeFileSync(join(PRERENDERED, "BUILD_ID"), "prerendered-build\n");

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  delete process.env.NEXT_PHASE;
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(BUILD, { recursive: true, force: true });
  rmSync(PRERENDERED, { recursive: true, force: true });
});

/**
 * The site booted with its products and docs stated in the options; `named`
 * false, it names no address of its own (no `baseUrl`, no production
 * address), so no page of it is rendered to make a copy.
 */
async function boot(
  dialect: TestDialect,
  { named = true } = {}
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    seedPublic: true,
    plugins: [
      seoPlugin({
        collections: [],
        ...(named ? { baseUrl: SITE } : {}),
        nextBuildDir: BUILD,
        codeAddresses: {
          // The last names no slug: it lists no page.
          "/products/[slug]": async () => [
            { slug: "anvil" },
            { slug: "rocket skates" },
            {},
          ],
          "/docs/[[...slug]]": {
            markdown: ({ params }) =>
              `# ${[params.slug ?? []].flat().join(" / ") || "Docs"}\n\nWritten for readers.`,
          },
          // A source that gives nothing for a page.
          "/guides/[topic]": { markdown: () => undefined },
        },
      }),
    ],
  });
  await lastCatchUp();
  await current.nextly.updateSingle({
    slug: SEO_SETTINGS_SLUG,
    data: {
      _overwrite: true,
      siteName: "Acme",
      productionAddresses: named ? [SITE] : [],
      plainTextCopies: true,
      llmsTxt: true,
    },
  });
  return current;
}

/** The sitemap's addresses. */
async function listed(): Promise<string[]> {
  const response = await createDynamicHandlers().GET(
    new Request(`${SITE}/admin/api/sitemap.xml`),
    { params: Promise.resolve({ params: ["sitemap.xml"] }) }
  );
  const body = await response.text();
  return [...body.matchAll(/<url><loc>([^<]*)<\/loc>/g)].map(
    match => match[1] ?? ""
  );
}

/** The site's Proxy, as an app wires it. */
const proxy = servedSite();

async function ask(path: string) {
  const response = await proxy(new Request(`${SITE}${path}`));
  return {
    type: response?.headers.get("content-type") ?? null,
    body: (await response?.text()) ?? "",
  };
}

describe.each(getConfiguredTestDialects())(
  "pages stated in codeAddresses (%s)",
  dialect => {
    it("lists a route's pages from the params the options state, none of them rendered", async () => {
      await boot(dialect);

      const products = (await listed()).filter(loc =>
        loc.startsWith(`${SITE}/products`)
      );

      expect(products.sort()).toEqual([
        `${SITE}/products/anvil`,
        `${SITE}/products/rocket%20skates`,
      ]);
    });

    it("copies a page built in code from the Markdown its route's options give, never rendering it", async () => {
      await boot(dialect);
      // The build rendered the docs page, recording it.
      process.env.NEXT_PHASE = "phase-production-build";
      await seoMetadata("/docs/guides/start", {
        metadata: { title: "Start here", description: "The first steps." },
      });
      delete process.env.NEXT_PHASE;
      // The page as its server renders it, which a copy must not be made from.
      const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("<main><p>Rendered</p></main>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        })
      );

      const copy = await ask("/docs/guides/start.md");

      expect(copy.type).toBe("text/markdown; charset=utf-8");
      expect(copy.body).toMatch(/^---\ntitle: "Start here[^"]*"\n/);
      expect(copy.body).toContain(`\nurl: ${SITE}/docs/guides/start\n`);
      expect(copy.body).toContain(
        "---\n\n# guides / start\n\nWritten for readers.\n"
      );
      expect(fetched).not.toHaveBeenCalled();
      // llms.txt links the copy, as it links every copied page.
      const llms = await (
        await createDynamicHandlers().GET(
          new Request(`${SITE}/admin/api/llms.txt`),
          { params: Promise.resolve({ params: ["llms.txt"] }) }
        )
      ).text();
      expect(llms).toContain(`(${SITE}/docs/guides/start.md)`);
    });

    it("links a Markdown copy where no page may be rendered, and none whose Markdown gives nothing", async () => {
      await boot(dialect, { named: false });
      process.env.NEXT_PHASE = "phase-production-build";
      await seoMetadata("/docs/guides/start");
      await seoMetadata("/guides/launch");
      delete process.env.NEXT_PHASE;

      const llms = await (
        await createDynamicHandlers().GET(
          new Request(`${SITE}/admin/api/llms.txt`),
          { params: Promise.resolve({ params: ["llms.txt"] }) }
        )
      ).text();
      expect(llms).toContain(`(${SITE}/docs/guides/start.md)`);
      expect(llms).toContain(`(${SITE}/guides/launch)`);
      expect(llms).not.toContain("/guides/launch.md");

      // The copy linked is served, and the one not linked is not.
      expect((await ask("/docs/guides/start.md")).body).toContain(
        "# guides / start\n\nWritten for readers.\n"
      );
      expect((await ask("/guides/launch.md")).type).not.toBe(
        "text/markdown; charset=utf-8"
      );
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "prerendered pages stated in codeAddresses (%s)",
  dialect => {
    it("lists the pages the options state of a route the build prerendered, none of them read through seoMetadata", async () => {
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        plugins: [
          seoPlugin({
            collections: [],
            baseUrl: SITE,
            nextBuildDir: PRERENDERED,
            // The products on sale; the build also prerendered one sold out,
            // which the site no longer states.
            codeAddresses: {
              "/shop/[slug]": () => [
                { slug: "anvil" },
                { slug: "rocket-skates" },
              ],
            },
          }),
        ],
      });
      await lastCatchUp();
      await current.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: { _overwrite: true, productionAddresses: [SITE] },
      });

      const products = (await listed()).filter(loc =>
        loc.startsWith(`${SITE}/shop`)
      );

      expect(products.sort()).toEqual([
        `${SITE}/shop/anvil`,
        `${SITE}/shop/rocket-skates`,
      ]);
    });
  }
);
