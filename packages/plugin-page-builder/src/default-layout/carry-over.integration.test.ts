/**
 * Header & footer sets carried over to each page's own header and footer, on
 * a real instance on every dialect, through the start a site upgrades with.
 *
 * A site is first booted as it stood before the upgrade (the harness holds the
 * carry-over back): its seeded default set with the starter header and footer,
 * a second set "Promo" with its own header and the default's footer, a set
 * that is not published, and a page on each, a page with "No header or
 * footer" on, and a published page whose working draft names Promo. Each page
 * is drawn through the real route. The same database is then started again
 * with the carry-over released, as an upgrade starts it, and every page must
 * draw exactly what it drew.
 *
 * The sets' storage outlives their screens: on a carried-over site, on one
 * whose carry-over has not finished, and on one starting this release with no
 * carry-over ever run, the sets' table and the page's and settings' set
 * columns are all still on the database, and no set route or screen is
 * declared.
 *
 * @module default-layout/carry-over.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import {
  definePlugin,
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import {
  createDynamicHandlers,
  registerCachedRead,
  runRegisteredRead,
} from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "../__tests__/site-database-harness";
import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";

import {
  carryOverMark,
  holdSetsCarryOverForTestHarness,
  isCarriedRecord,
  SETS_CARRY_OVER_CONTEXT_KEY,
  SETS_RETIRING,
} from "./carry-over";
import { CARRY_OVER_UNFINISHED } from "./sets-pass";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { readLayoutSettings } from "./store";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

/** The carry-over's own context, which its retirement admits. */
const AS_CARRY_OVER = { [SETS_CARRY_OVER_CONTEXT_KEY]: true };

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

/** The text inside the drawn header, or footer; empty when none is drawn. */
const regionText = (html: string, part: "header" | "footer") =>
  new RegExp(`<${part} data-nextly-region="${part}">(.*?)</${part}>`, "s")
    .exec(html)?.[1]
    ?.replace(/<[^>]+>/g, "")
    .trim() ?? "";

/** What a probe plugin reaches: the page builder's options table. */
interface Probe {
  db?: PluginDatabase;
  /** The probe's own context, which an archive's rebuild is handed. */
  ctx?: PluginContext;
  dialect?: Parameters<typeof carryOverMark>[1];
  /** Whether a set's delete is refused, as a database failing part way. */
  failRemoval: boolean;
}

/** A plugin that hands the test the plugin database, and can fail a removal. */
function probePlugin(probe: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/carry-over-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      probe.ctx = ctx;
      probe.db = ctx.db;
      probe.dialect = ctx.dialect;
      ctx.hooks.on("beforeDelete", LAYOUTS_SLUG, () => {
        if (probe.failRemoval) {
          throw NextlyError.internal({
            logMessage: "the database went away while removing a set",
          });
        }
      });
    },
  });
}

/** The routes the sets' screens and actions called, removed with them. */
const REMOVED_SET_ROUTES: readonly string[] = [
  "/layouts/:id/make-default",
  "/layouts/:id/remove",
  "/layouts/counts",
  "/layouts/:id/title",
  "/layouts/:id/duplicate",
  "/layouts/new",
  "/layouts/:id/areas/:area",
  "/layouts/areas/:area/component",
  "/default-layout/areas/:area",
  "/layouts/area-choices",
];

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

describe.each(getConfiguredTestDialects())(
  "header & footer sets carried over (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let installed: PluginDefinition | undefined;
    let database: SiteDatabase | undefined;
    const probe: Probe = { failRemoval: false };
    let warnings: string[] = [];

    const logger: NonNullable<CreateTestNextlyOptions["logger"]> = {
      debug() {},
      info() {},
      warn(message) {
        warnings.push(String(message));
      },
      error() {},
    };

    beforeAll(() => {
      // Reading straight through: these tests are about what is drawn.
      registerCachedRead(async key => runRegisteredRead(key), true);
    });

    afterAll(() => {
      registerCachedRead(async () => undefined, false);
    });

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
      warnings = [];
      probe.failRemoval = false;
      holdSetsCarryOverForTestHarness(true);
      vi.unstubAllEnvs();
    });

    /** Start the site on `on`, holding the carry-over back or not. */
    async function startOn(
      on: SiteDatabase,
      carryOver: "held" | "released"
    ): Promise<TestNextly> {
      await current?.destroy();
      holdSetsCarryOverForTestHarness(carryOver === "held");
      installed = pageBuilder();
      current = await createTestNextly({
        adapter: await adapterOn(on),
        logger,
        plugins: [installed, probePlugin(probe)],
        // The boot's permission seeding, which stores the plugin's own
        // grants (`manage-page-builder-site`) beside the collections'.
        seedPublic: true,
      });
      return current;
    }

    function mark() {
      if (probe.db === undefined || probe.dialect === undefined) {
        throw new Error("the probe did not boot");
      }
      return carryOverMark(probe.db, probe.dialect);
    }

    async function component(
      t: TestNextly,
      slug: string,
      text: string,
      status: "published" | "draft" = "published"
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: COMPONENTS_SLUG,
          data: {
            title: slug,
            slug,
            content: {
              formatVersion: 1,
              kind: "component",
              nodes: [heading(`${slug}-h`, text)],
            },
            status,
          },
          overrideAccess: true,
        })
      );
    }

    async function set(
      t: TestNextly,
      slug: string,
      areas: { area: string; component: string }[],
      status: "published" | "draft" = "published"
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: LAYOUTS_SLUG,
          data: { title: slug, slug, areas, status },
          overrideAccess: true,
          context: AS_CARRY_OVER,
        })
      );
    }

    async function page(
      t: TestNextly,
      slug: string,
      choice: Record<string, unknown>
    ): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: PAGES_SLUG,
          data: {
            title: slug,
            slug,
            content: {
              formatVersion: 1,
              kind: "page",
              nodes: [heading(`${slug}-body`, `Body of ${slug}`)],
            },
            ...choice,
            status: "published",
          },
          overrideAccess: true,
          context: AS_CARRY_OVER,
        })
      );
    }

    /** Draw one page through the real route: its header and footer text. */
    async function drawn(
      t: TestNextly,
      slug: string
    ): Promise<{ header: string; footer: string }> {
      const route = createPublicBlocksPage({
        collections: [PAGES_SLUG],
        field: "content",
        nextly: t.nextly as never,
        blocks: createBlockResolver(coreBlocks),
        layouts: pageBuilderLayouts({ nextly: t.nextly }),
      });
      const element = (await route.ContentPage({
        params: { slug: [slug] },
      })) as ReactElement;
      // Streamed to the end: a header's menu is drawn asynchronously.
      const stream = await renderToReadableStream(element, {
        onError(error) {
          throw error;
        },
      });
      await stream.allReady;
      const html = await new Response(stream).text();
      return {
        header: regionText(html, "header"),
        footer: regionText(html, "footer"),
      };
    }

    /** A page's stored part and set fields, read as the carry-over reads. */
    async function stored(
      t: TestNextly,
      id: string,
      draft = false
    ): Promise<Record<string, unknown>> {
      const row = (await t.nextly.findByID({
        collection: PAGES_SLUG,
        id,
        draft,
        depth: 0,
        overrideAccess: true,
        context: AS_CARRY_OVER,
      })) as Record<string, unknown>;
      return {
        layout: row.layout ?? null,
        noHeaderFooter: row.noHeaderFooter === true,
        header: row.header ?? null,
        noHeader: row.noHeader === true,
        footer: row.footer ?? null,
        noFooter: row.noFooter === true,
      };
    }

    /** The site as it stood before the upgrade, on a database of its own. */
    async function siteBeforeTheUpgrade() {
      database = await siteDatabase(dialect, "sets_carry_over");
      const t = await startOn(database, "held");
      const settings = await readLayoutSettings(t.nextly, SLUGS);
      const main = settings.defaultLayout;
      if (main === null) throw new Error("the start seeded no default set");
      const mainRow = (await t.nextly.findByID({
        collection: LAYOUTS_SLUG,
        id: main,
        depth: 0,
        overrideAccess: true,
      })) as { areas: { area: string; component: string }[] };
      const partOf = (area: string) =>
        String(mainRow.areas.find(row => row.area === area)?.component);
      const ids = {
        mainHeader: partOf("header"),
        mainFooter: partOf("footer"),
        promoHeader: await component(t, "promo-header", "Promo header"),
        draftHeader: await component(
          t,
          "draft-header",
          "Draft header",
          "draft"
        ),
      };
      const promo = await set(t, "promo", [
        { area: "header", component: ids.promoHeader },
        { area: "footer", component: ids.mainFooter },
      ]);
      const unfinished = await set(
        t,
        "unfinished",
        [{ area: "header", component: ids.promoHeader }],
        "draft"
      );
      // A published set naming a header that was never published.
      const fresh = await set(t, "fresh", [
        { area: "header", component: ids.draftHeader },
        { area: "footer", component: ids.mainFooter },
      ]);
      const pages = {
        home: await page(t, "home", {}),
        onFresh: await page(t, "on-fresh", { layout: fresh }),
        blackFriday: await page(t, "black-friday", { layout: promo }),
        landing: await page(t, "landing", { noHeaderFooter: true }),
        onUnpublished: await page(t, "on-unpublished", { layout: unfinished }),
        drafted: await page(t, "drafted", {}),
      };
      // An edit held as the published page's working draft, naming Promo.
      await t.nextly.update({
        collection: PAGES_SLUG,
        id: pages.drafted,
        data: { layout: promo, _overwrite: true },
        overrideAccess: true,
        context: AS_CARRY_OVER,
      });
      return { t, ids, sets: { main, promo, unfinished, fresh }, pages };
    }

    const SLUG_OF = {
      home: "home",
      onFresh: "on-fresh",
      blackFriday: "black-friday",
      landing: "landing",
      onUnpublished: "on-unpublished",
      drafted: "drafted",
    } as const;

    /**
     * What every page draws, but the one on a set naming a header that was
     * never published: that set could not draw it, and the page now shows the
     * site's header until it is published (checked on its own).
     */
    function drawable(
      drawnPages: Record<string, { header: string; footer: string }>
    ) {
      return Object.fromEntries(
        Object.entries(drawnPages).filter(([key]) => key !== "onFresh")
      );
    }

    async function everyPageDrawn(t: TestNextly) {
      const out: Record<string, { header: string; footer: string }> = {};
      for (const [key, slug] of Object.entries(SLUG_OF)) {
        out[key] = await drawn(t, slug);
      }
      return out;
    }

    it("draws every page as before once an upgraded site starts, gives each its parts, and retires the sets", async () => {
      const before = await siteBeforeTheUpgrade();
      const drawnBefore = await everyPageDrawn(before.t);
      // The site as it was: Promo's header with the default footer, the
      // switch drawing nothing, an unpublished set falling back.
      expect(drawnBefore.blackFriday.header).toContain("Promo header");
      expect(drawnBefore.landing).toEqual({ header: "", footer: "" });
      expect(drawnBefore.onUnpublished).toEqual(drawnBefore.home);

      const t = await startOn(database!, "released");

      const drawnAfter = await everyPageDrawn(t);
      expect(drawable(drawnAfter)).toEqual(drawable(drawnBefore));
      expect(warnings.filter(line => line.includes("carried over"))).toEqual(
        []
      );
      expect(isCarriedRecord(await mark().read())).toBe(true);

      const settings = await readLayoutSettings(t.nextly, SLUGS);
      expect(settings.defaultLayout).toBeNull();
      expect(settings.parts).toEqual({
        defaultHeader: before.ids.mainHeader,
        noDefaultHeader: false,
        defaultFooter: before.ids.mainFooter,
        noDefaultFooter: false,
      });
      const following = {
        layout: null,
        noHeaderFooter: false,
        header: null,
        noHeader: false,
        footer: null,
        noFooter: false,
      };
      expect(await stored(t, before.pages.home)).toEqual(following);
      expect(await stored(t, before.pages.onUnpublished)).toEqual(following);
      // A part equal to the default's follows the site; the other is named.
      expect(await stored(t, before.pages.blackFriday)).toEqual({
        ...following,
        header: before.ids.promoHeader,
      });
      // A set's header that was never published could not be drawn; the
      // page names it, and shows the site's header until it is published.
      expect(drawnBefore.onFresh.header).toContain("could not be loaded");
      expect(drawnAfter.onFresh.header).toContain("Your site name");
      expect(await stored(t, before.pages.onFresh)).toEqual({
        ...following,
        header: before.ids.draftHeader,
      });
      expect(await stored(t, before.pages.landing)).toEqual({
        ...following,
        noHeader: true,
        noFooter: true,
      });
      // The working draft was carried too; the live row named nothing.
      expect(await stored(t, before.pages.drafted, true)).toEqual({
        ...following,
        header: before.ids.promoHeader,
      });
      expect(await stored(t, before.pages.drafted)).toEqual(following);

      // The sets are gone, and a page following the site meets a change of
      // the site's footer: the old rule would have frozen it.
      const sets = await t.nextly.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        depth: 0,
        overrideAccess: true,
      });
      expect(sets.items).toEqual([]);
    });

    it("answers not found for the sets' collection to everyone, and keeps the page's set fields out of reads and writes", async () => {
      const before = await siteBeforeTheUpgrade();
      const reader = await personWith(before.t, [
        "read-layouts",
        "read-components",
      ]);
      expect(await collectionStatus(before.t, reader)).toBe(200);
      const t = await startOn(database!, "released");

      expect(await collectionStatus(t, reader)).toBe(404);
      // The list a page's Header row offers is not a set's, and still answers.
      expect(
        await pluginGetStatus(
          t,
          reader,
          ["layouts", "area-components"],
          "area=header"
        )
      ).toBe(200);
      await expect(
        t.nextly.find({
          collection: LAYOUTS_SLUG,
          user: { id: reader },
          overrideAccess: false,
        })
      ).rejects.toSatisfy(error => NextlyError.isNotFound(error));
      await expect(
        t.nextly.create({
          collection: LAYOUTS_SLUG,
          data: { title: "New", slug: "new", areas: [], status: "published" },
          overrideAccess: true,
        })
      ).rejects.toSatisfy(error => NextlyError.isNotFound(error));

      // A person's read no longer carries the set fields.
      const read = (await t.nextly.findByID({
        collection: PAGES_SLUG,
        id: before.pages.landing,
        depth: 0,
        user: { id: reader },
        overrideAccess: false,
      })) as Record<string, unknown>;
      expect(Object.hasOwn(read, "title")).toBe(true);
      expect(Object.hasOwn(read, "layout")).toBe(false);
      expect(Object.hasOwn(read, "noHeaderFooter")).toBe(false);
      // A write sending the old switch keeps its meaning: None for each part
      // it does not choose, and the set is not stored.
      await t.nextly.update({
        collection: PAGES_SLUG,
        id: before.pages.home,
        data: {
          noHeaderFooter: true,
          header: before.ids.promoHeader,
          layout: before.sets.promo,
          status: "published",
          _overwrite: true,
        },
        overrideAccess: true,
      });
      expect(await stored(t, before.pages.home)).toEqual({
        layout: null,
        noHeaderFooter: false,
        header: before.ids.promoHeader,
        noHeader: false,
        footer: null,
        noFooter: true,
      });
    });

    it("lets Settings change a carried-over site's default footer, which every page that follows it draws", async () => {
      const before = await siteBeforeTheUpgrade();
      const t = await startOn(database!, "released");
      const newFooter = await component(t, "new-footer", "New footer");
      const manager = await personWith(t, [
        "manage-page-builder-site",
        "update-components",
        "publish-components",
      ]);

      const saved = await putSiteParts(t, manager, {
        footer: { kind: "component", id: newFooter },
      });

      expect(saved).toBe(200);
      expect((await readLayoutSettings(t.nextly, SLUGS)).parts).toMatchObject({
        defaultHeader: before.ids.mainHeader,
        defaultFooter: newFooter,
      });
      // Home follows both defaults; Black Friday names its own header and
      // follows the site's footer; Landing chose None for both.
      expect((await drawn(t, "home")).footer).toContain("New footer");
      expect(await drawn(t, "black-friday")).toMatchObject({
        header: expect.stringContaining("Promo header"),
        footer: expect.stringContaining("New footer"),
      });
      expect(await drawn(t, "landing")).toEqual({ header: "", footer: "" });
    });

    it("keeps the part a published page's working draft chose when a write sends the old switch", async () => {
      const before = await siteBeforeTheUpgrade();
      const t = await startOn(database!, "released");
      // A status-less update of a published page is held as its working
      // draft: here the draft names the Promo header, the live row nothing.
      await t.nextly.update({
        collection: PAGES_SLUG,
        id: before.pages.home,
        data: { header: before.ids.promoHeader, _overwrite: true },
        overrideAccess: true,
      });
      await t.nextly.update({
        collection: PAGES_SLUG,
        id: before.pages.home,
        data: { noHeaderFooter: true, _overwrite: true },
        overrideAccess: true,
      });

      expect(await stored(t, before.pages.home, true)).toMatchObject({
        header: before.ids.promoHeader,
        noHeader: false,
        noFooter: true,
      });
    });

    it("keeps the set a page still holds when a write only turns the old switch off, while the carry-over runs", async () => {
      const before = await siteBeforeTheUpgrade();
      // The carry-over has started (its record says so) and not reached the
      // page, which still stores Promo.
      await mark().write(SETS_RETIRING);
      await before.t.nextly.update({
        collection: PAGES_SLUG,
        id: before.pages.blackFriday,
        data: { noHeaderFooter: false, status: "published", _overwrite: true },
        overrideAccess: true,
      });

      expect(await stored(before.t, before.pages.blackFriday)).toMatchObject({
        layout: null,
        header: before.ids.promoHeader,
        noHeader: false,
        footer: null,
        noFooter: false,
      });
    });

    it("leaves the sets in place and every page drawn as before when a start's carry-over fails part way, says so, and finishes on the next start", async () => {
      const before = await siteBeforeTheUpgrade();
      const drawnBefore = await everyPageDrawn(before.t);
      const reader = await personWith(before.t, ["read-layouts"]);

      probe.failRemoval = true;
      const t = await startOn(database!, "released");

      expect(warnings).toContain(CARRY_OVER_UNFINISHED);
      expect(await mark().read()).toBe(SETS_RETIRING);
      expect(drawable(await everyPageDrawn(t))).toEqual(drawable(drawnBefore));
      const sets = await t.nextly.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        depth: 0,
        overrideAccess: true,
      });
      expect(sets.items.length).toBe(4);
      // Still offered: the carry-over did not finish.
      expect(await collectionStatus(t, reader)).toBe(200);
      // But no set is changed while it runs: the pass has read them.
      await expect(
        t.nextly.update({
          collection: LAYOUTS_SLUG,
          id: before.sets.promo,
          data: { title: "Promo, renamed", _overwrite: true },
          overrideAccess: true,
        })
      ).rejects.toSatisfy(error => NextlyError.isNotFound(error));
      // A page put on a set while the carry-over runs keeps the parts the
      // set draws, so the walk it may have passed loses nothing.
      const late = idOf(
        await t.nextly.create({
          collection: PAGES_SLUG,
          data: {
            title: "late",
            slug: "late",
            content: { formatVersion: 1, kind: "page", nodes: [] },
            layout: before.sets.promo,
            // A draft, so no list of the site's pages the starter footer
            // draws changes under the pages compared below.
            status: "draft",
          },
          overrideAccess: true,
        })
      );
      expect(await stored(t, late)).toMatchObject({
        layout: null,
        header: before.ids.promoHeader,
        noHeader: false,
        footer: null,
        noFooter: false,
      });

      probe.failRemoval = false;
      warnings = [];
      const again = await startOn(database!, "released");
      expect(warnings).not.toContain(CARRY_OVER_UNFINISHED);
      expect(isCarriedRecord(await mark().read())).toBe(true);
      expect(drawable(await everyPageDrawn(again))).toEqual(
        drawable(drawnBefore)
      );
    });

    /*
     * The sets' screens and write routes are gone, and their storage stays:
     * the `layouts` collection, a page's `layout` and `noHeaderFooter`, and
     * the settings' `defaultLayout` and `seededLayout` stay declared, so no
     * upgrade's migration drops them, and the carry-over reads them on every
     * site that has not run it yet.
     */
    it("keeps a carried-over site's set storage, with every page drawn as before and no set route or screen offered", async () => {
      const before = await siteBeforeTheUpgrade();
      const drawnBefore = await everyPageDrawn(before.t);
      // The site carries its sets over on a start of the release before.
      await startOn(database!, "released");
      const carried = await mark().read();
      expect(isCarriedRecord(carried)).toBe(true);
      warnings = [];

      // Then it upgrades: a start on a site whose carry-over is done.
      const t = await startOn(database!, "released");

      // The record is the one the earlier start wrote: this start carried
      // nothing over again, it found the carry-over done.
      expect(await mark().read()).toBe(carried);
      expect(warnings.filter(line => line.includes("carried over"))).toEqual(
        []
      );
      expect(drawable(await everyPageDrawn(t))).toEqual(drawable(drawnBefore));
      await expectSetStorageKept(t);
      expect(setScreensAndRoutesOffered()).toEqual([]);
    });

    it("removes nothing on a site whose carry-over has not finished, drawing every page as before", async () => {
      const before = await siteBeforeTheUpgrade();
      const drawnBefore = await everyPageDrawn(before.t);

      probe.failRemoval = true;
      const t = await startOn(database!, "released");

      expect(warnings).toContain(CARRY_OVER_UNFINISHED);
      expect(await mark().read()).toBe(SETS_RETIRING);
      expect(drawable(await everyPageDrawn(t))).toEqual(drawable(drawnBefore));
      await expectSetStorageKept(t);
      // Every set is where it was: none is removed until every page is
      // carried over, and their table stays after that.
      const sets = await t.nextly.find({
        collection: LAYOUTS_SLUG,
        status: "all",
        depth: 0,
        overrideAccess: true,
      });
      expect(sets.items.map(row => String(row.id)).sort()).toEqual(
        Object.values(before.sets).sort()
      );
      expect(setScreensAndRoutesOffered()).toEqual([]);
    });

    it("carries over a site that never ran the carry-over on its first start on this release, and drops nothing", async () => {
      // A site as an earlier release left it: its sets, its pages on them,
      // and no record of a carry-over in the plugin's options table.
      const before = await siteBeforeTheUpgrade();
      expect(await mark().read()).toBeNull();
      const drawnBefore = await everyPageDrawn(before.t);

      const t = await startOn(database!, "released");

      expect(warnings.filter(line => line.includes("carried over"))).toEqual(
        []
      );
      expect(isCarriedRecord(await mark().read())).toBe(true);
      expect(drawable(await everyPageDrawn(t))).toEqual(drawable(drawnBefore));
      expect(await stored(t, before.pages.blackFriday)).toMatchObject({
        layout: null,
        header: before.ids.promoHeader,
      });
      await expectSetStorageKept(t);
      expect(setScreensAndRoutesOffered()).toEqual([]);
    });

    it("carries over, by the same rule, a set and a page an import brings back after the upgrade", async () => {
      const before = await siteBeforeTheUpgrade();
      let t = await startOn(database!, "released");
      expect(isCarriedRecord(await mark().read())).toBe(true);

      // What an archive made before the upgrade writes: a set and a page on
      // it, past the hooks, as an import writes; then the plugin's rebuild
      // the import ends with.
      const restoredHeader = await component(t, "restored-header", "Restored");
      const restoredSet = await set(t, "restored", [
        { area: "header", component: restoredHeader },
      ]);
      const restoredPage = await page(t, "restored-page", {
        layout: restoredSet,
      });
      const rebuild = installed?.contributes?.archive?.rebuild;
      if (rebuild === undefined || probe.ctx === undefined) {
        throw new Error("the page builder contributed no archive rebuild");
      }
      await rebuild(probe.ctx, { runId: "restore-under-test", kind: "import" });
      expect(await mark().read()).toBe(SETS_RETIRING);
      // Until the next pass, the restored page draws by its set.
      const drawnBefore = await drawn(t, "restored-page");
      expect(drawnBefore.header).toContain("Restored");
      expect(drawnBefore.footer).toBe("");

      t = await startOn(database!, "released");

      expect(await drawn(t, "restored-page")).toEqual(drawnBefore);
      expect(await stored(t, restoredPage)).toEqual({
        layout: null,
        noHeaderFooter: false,
        header: restoredHeader,
        noHeader: false,
        footer: null,
        noFooter: true,
      });
      expect(isCarriedRecord(await mark().read())).toBe(true);
      void before;
    });

    let roles = 0;

    /** A person holding exactly the permissions named. */
    async function personWith(
      t: TestNextly,
      permissions: string[]
    ): Promise<string> {
      roles += 1;
      const user = await t.nextly.users.create({
        email: `reader-${roles}@example.com`,
        password: "Password123!",
        data: { name: `Reader ${roles}`, isActive: true },
      });
      const all = await t.nextly.permissions.find({ limit: 1000 });
      const role = await t.nextly.roles.create({
        data: {
          name: `Role ${roles}`,
          slug: `r-${roles}`,
          permissionIds: permissions.map(slug => {
            const found = all.items.find(item => item.slug === slug);
            if (found === undefined) throw new Error(`${slug} is not seeded`);
            return found.id;
          }),
        },
      });
      await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
        user.item.id,
        role.item.id
      );
      return user.item.id;
    }

    /** A signed-in session cookie for `userId`. */
    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** Save the site's default parts through Settings' route, as `userId`. */
    async function putSiteParts(
      t: TestNextly,
      userId: string,
      body: Record<string, unknown>
    ): Promise<number> {
      const cookie = await sessionOf(t, userId);
      const sub = ["site", "parts"];
      const response = await createDynamicHandlers().PUT(
        new Request(
          `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}`,
          {
            method: "PUT",
            headers: {
              cookie: `${cookie}; nextly_csrf=${CSRF}`,
              "x-csrf-token": CSRF,
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }
        ),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      if (response.status !== 200) {
        throw new Error(
          `site parts: ${response.status} ${await response.text()}`
        );
      }
      return response.status;
    }

    /** GET one of the plugin's routes as `userId`: the answer's status. */
    async function pluginGetStatus(
      t: TestNextly,
      userId: string,
      sub: string[],
      query: string
    ): Promise<number> {
      const cookie = await sessionOf(t, userId);
      const response = await createDynamicHandlers().GET(
        new Request(
          `${ORIGIN}/api/plugins/${PAGE_BUILDER_PLUGIN_NAME}/${sub.join("/")}?${query}`,
          { headers: { cookie } }
        ),
        {
          params: Promise.resolve({
            params: ["plugins", ...PAGE_BUILDER_PLUGIN_NAME.split("/"), ...sub],
          }),
        }
      );
      return response.status;
    }

    /**
     * What of the sets' removed screens and routes the installed plugin still
     * declares: their write routes, the set's view in the builder, and the
     * set form's toolbar slot.
     */
    function setScreensAndRoutesOffered(): string[] {
      const contributes = installed?.contributes;
      const routes = (contributes?.routes ?? [])
        .map(route => route.path)
        .filter(path => REMOVED_SET_ROUTES.includes(path));
      const views =
        contributes?.admin?.views?.[LAYOUTS_SLUG] === undefined
          ? []
          : [`view of ${LAYOUTS_SLUG}`];
      const slot =
        contributes?.admin !== undefined &&
        "entryFormToolbarSlot" in contributes.admin
          ? ["entry form toolbar slot"]
          : [];
      return [...routes, ...views, ...slot];
    }

    /**
     * The sets' storage, still on the database: the sets' table, a page's two
     * set columns and the settings' two set columns. Read with SQL, so a
     * column a declaration no longer offers is still found where it is kept.
     */
    async function expectSetStorageKept(t: TestNextly): Promise<void> {
      const collections = t.getService(
        "collectionRegistryService"
      ) as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const singles = t.getService("singleRegistryService") as unknown as {
        getSingleBySlug(slug: string): Promise<{ tableName: string } | null>;
      };
      const sets = (await collections.getCollectionBySlug(LAYOUTS_SLUG))
        ?.tableName;
      const pages = (await collections.getCollectionBySlug(PAGES_SLUG))
        ?.tableName;
      const settings = (
        await singles.getSingleBySlug(PAGE_BUILDER_SETTINGS_SLUG)
      )?.tableName;
      if (sets === undefined || pages === undefined || settings === undefined) {
        throw new Error("a set storage table is not registered");
      }
      expect(await t.adapter.tableExists(sets)).toBe(true);
      const name = (part: string) =>
        dialect === "mysql" ? `\`${part}\`` : `"${part}"`;
      // A select naming a column that is gone fails, on every dialect.
      await t.adapter.executeQuery(
        `SELECT ${name("layout")}, ${name("no_header_footer")} FROM ${name(pages)} WHERE 1 = 0`
      );
      await t.adapter.executeQuery(
        `SELECT ${name("default_layout")}, ${name("seeded_layout")} FROM ${name(settings)} WHERE 1 = 0`
      );
    }

    /** GET the sets' entries over REST as `userId`: the answer's status. */
    async function collectionStatus(
      t: TestNextly,
      userId: string
    ): Promise<number> {
      const cookie = await sessionOf(t, userId);
      const path = ["collections", LAYOUTS_SLUG, "entries"];
      const response = await createDynamicHandlers().GET(
        new Request(`${ORIGIN}/api/${path.join("/")}`, {
          headers: { cookie },
        }),
        { params: Promise.resolve({ params: path }) }
      );
      return response.status;
    }
  }
);
