/**
 * What `next build` costs the database for each page built in code, on every
 * configured dialect: a page whose head and structured data are read through
 * `seoMetadata` and `seoStructuredData` while the build prerenders it.
 *
 * Each statement is a round trip, and a site's build often runs far from its
 * database, so the count per page is what decides how long a build of many
 * pages takes. Once a build worker has rendered one page:
 *
 * - the site's SEO settings are not read again for another page;
 * - a page's own row is read at most once for its head and its structured
 *   data together;
 * - the page is recorded as one this build has in one statement;
 * - rendering the same pages again with nothing changed writes nothing but
 *   that record.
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
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { statementsOf, writesAmong } from "../../__tests__/count-statements";
import { lastCatchUp } from "../../address-record/catch-up";
import { seoPlugin } from "../../plugin";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";
import { seoMetadata, seoStructuredData } from "../metadata";

const SITE = "https://acme.example";

/** A production build of a shop, its id written as `next build` writes it. */
function buildDir(id: string): string {
  const dir = mkdtempSync(join(tmpdir(), "seo-build-cost-"));
  mkdirSync(join(dir, "server"), { recursive: true });
  writeFileSync(
    join(dir, "server/app-paths-manifest.json"),
    JSON.stringify({
      "/(site)/shop/[slug]/page": "app/(site)/shop/[slug]/page.js",
    })
  );
  writeFileSync(join(dir, "BUILD_ID"), `${id}\n`);
  return dir;
}

const dirs: string[] = [];
let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  delete process.env.NEXT_PHASE;
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** One page as a build renders it: its head, then its body's structured data. */
async function render(path: string): Promise<void> {
  const own = { metadata: { title: `Product ${path}` } };
  await seoMetadata(path, own);
  await seoStructuredData(path, own);
}

/** The statements among `sent` that read or write `table`. */
const touching = (sent: readonly string[], table: RegExp) =>
  sent.filter(sql => table.test(sql));

const SETTINGS = /single_seo_settings/i;
const CODE_PAGES = /nx_seo_code_pages/i;
const RECORD = /seo__code_addresses/i;
const PAGES = ["/shop/a", "/shop/b", "/shop/c", "/shop/d", "/shop/e"];

/**
 * The reads of a page's row by its address among `sent`: each read is a
 * select of the row and a count beside it, so only the select is counted.
 */
const rowReads = (sent: readonly string[]) =>
  sent.filter(
    sql =>
      !/count\(/i.test(sql) &&
      /^\s*select\b[\s\S]*from\s+["`]?dc_nx_seo_code_pages["`]?\s+where\b[\s\S]*path_key/i.test(
        sql
      )
  ).length;

describe.each(getConfiguredTestDialects())(
  "the cost of a build's pages built in code (%s)",
  (dialect: TestDialect) => {
    it("reads the settings once, each page's row at most twice, records each page in one statement, and rewrites nothing unchanged", async () => {
      const dir = buildDir("cost-build-one");
      dirs.push(dir);
      current = await createTestNextly({
        dialect,
        seedPublic: true,
        plugins: [seoPlugin({ baseUrl: SITE, nextBuildDir: dir })],
      });
      await lastCatchUp();
      await current.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: { _overwrite: true, siteName: "Acme" },
      });

      process.env.NEXT_PHASE = "phase-production-build";
      // The worker's first page, which reads what every page shares.
      await render("/shop/first");

      const sent = await statementsOf(dialect, async () => {
        for (const path of PAGES) await render(path);
      });

      // The settings were read for the first page, and not again.
      expect(touching(sent, SETTINGS)).toEqual([]);
      // Each page recorded as one this build has, in one statement.
      expect(touching(sent, RECORD)).toHaveLength(PAGES.length);
      expect(writesAmong(touching(sent, RECORD))).toHaveLength(PAGES.length);
      // Each page's row read at most twice: before its first record makes
      // it, and once after, for every later ask of its head and structured
      // data together.
      expect(rowReads(sent)).toBeLessThanOrEqual(2 * PAGES.length);

      // The next build renders the same pages, nothing about them changed.
      writeFileSync(join(dir, "BUILD_ID"), "cost-build-two\n");
      const rebuilt = await statementsOf(dialect, async () => {
        for (const path of PAGES) await render(path);
      });

      // Nothing is written but the new build's record of its pages: no
      // page's row is rewritten when nothing about it changed.
      expect(writesAmong(rebuilt).filter(sql => !RECORD.test(sql))).toEqual([]);
      expect(rowReads(rebuilt)).toBeLessThanOrEqual(PAGES.length);
      expect(touching(rebuilt, SETTINGS)).toEqual([]);
    });
  }
);
