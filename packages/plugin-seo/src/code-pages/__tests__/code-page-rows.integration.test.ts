/**
 * The rows that hold pages built in code, on every configured dialect: one
 * per address, whatever the pages are called. Pages a route names alike,
 * such as products sharing a name, rendered at once by the build's workers,
 * each get their row and are each listed in the sitemap.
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
import { seoMetadata } from "../metadata";

const SITE = "https://acme.example";

/** The shop's pages, every one of them called "Running shoe". */
const PAGES = [
  "/shop/trail-runner",
  "/shop/road-runner",
  "/shop/track-spike",
  "/shop/marathon",
  "/shop/sprint",
  "/shop/fell-runner",
];

/** A production build of a shop whose product route declared its pages. */
const BUILD = mkdtempSync(join(tmpdir(), "seo-code-page-rows-"));
mkdirSync(join(BUILD, "server"), { recursive: true });
writeFileSync(
  join(BUILD, "server/app-paths-manifest.json"),
  JSON.stringify({
    "/(site)/shop/[slug]/page": "app/(site)/shop/[slug]/page.js",
  })
);
writeFileSync(
  join(BUILD, "prerender-manifest.json"),
  JSON.stringify({
    version: 4,
    routes: Object.fromEntries(
      PAGES.map(path => [path, { srcRoute: "/shop/[slug]" }])
    ),
  })
);

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  delete process.env.NEXT_PHASE;
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(BUILD, { recursive: true, force: true });
});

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

describe.each(getConfiguredTestDialects())(
  "the rows of pages built in code (%s)",
  (dialect: TestDialect) => {
    it("keeps one row per address for pages named alike, rendered at once", async () => {
      current = await createTestNextly({
        dialect,
        plugins: [seoPlugin({ baseUrl: SITE, nextBuildDir: BUILD })],
        seedPublic: true,
      });
      await lastCatchUp();
      const t = current;

      // As `next build` renders them, several at a time.
      process.env.NEXT_PHASE = "phase-production-build";
      await Promise.all(
        PAGES.map(path => seoMetadata(path, { name: "Running shoe" }))
      );
      delete process.env.NEXT_PHASE;

      const rows = (
        await t.nextly.find({ collection: "nx_seo_code_pages", limit: 100 })
      ).items as { path?: unknown; connected?: unknown; name?: unknown }[];
      expect(rows.map(row => row.path).sort()).toEqual([...PAGES].sort());
      for (const row of rows) {
        expect(row.connected).toBe(true);
        expect(row.name).toBe("Running shoe");
      }

      const locs = await listed();
      for (const path of PAGES) expect(locs).toContain(`${SITE}${path}`);
    });

    it("keeps a page's row when the page renders again under another name", async () => {
      current = await createTestNextly({
        dialect,
        plugins: [seoPlugin({ baseUrl: SITE, nextBuildDir: BUILD })],
        seedPublic: true,
      });
      await lastCatchUp();
      const t = current;

      process.env.NEXT_PHASE = "phase-production-build";
      await seoMetadata("/shop/trail-runner", { name: "Running shoe" });
      await seoMetadata("/shop/road-runner", { name: "Running shoe" });
      await seoMetadata("/shop/trail-runner", { name: "Trail shoe" });
      delete process.env.NEXT_PHASE;

      const rows = (
        await t.nextly.find({ collection: "nx_seo_code_pages", limit: 100 })
      ).items as { path?: unknown; name?: unknown }[];
      expect(
        rows
          .map(row => [row.path, row.name])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      ).toEqual([
        ["/shop/road-runner", "Running shoe"],
        ["/shop/trail-runner", "Trail shoe"],
      ]);
    });
  }
);
