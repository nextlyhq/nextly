/**
 * A page chooses its header and its footer separately, through the real path:
 * pages and components written through the Direct API, the site's defaults
 * set through the settings' one marked write, and each page drawn by the real
 * route helper (`createPublicBlocksPage` with the plugin's
 * `pageBuilderLayouts()`). The plugin's own reader (`effectivePartsFor`) is
 * asked beside each render, and must give the same answer: one rule.
 *
 * @module __tests__/page-parts.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { registerCachedRead, runRegisteredRead } from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { effectivePartsFor } from "../default-layout/effective-parts";
import {
  PAGE_BUILDER_SETTINGS_SLUG,
  SETTINGS_WRITE_REFUSAL,
} from "../default-layout/settings-single";
import { saveSiteParts } from "../default-layout/site-parts-route";
import {
  readLayoutSettings,
  writeSitePartDefault,
  type SitePartValue,
} from "../default-layout/store";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
  components: COMPONENTS_SLUG,
} as const;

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
  new RegExp(`<${part} data-nextly-region="${part}">(.*?)</${part}>`, "s").exec(
    html
  )?.[1] ?? "";

describe.each(getConfiguredTestDialects())(
  "a page chooses its header and its footer separately (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    const ids: Record<string, string> = {};

    async function component(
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

    async function page(
      slug: string,
      parts: Record<string, unknown> = {}
    ): Promise<void> {
      ids[slug] = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: slug,
            slug,
            content: {
              formatVersion: 1,
              kind: "page",
              nodes: [heading(`${slug}-body`, `Body of ${slug}`)],
            },
            ...parts,
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    async function setDefault(
      part: "header" | "footer",
      value: SitePartValue
    ): Promise<void> {
      await writeSitePartDefault(
        t.nextly,
        SLUGS,
        await readLayoutSettings(t.nextly, SLUGS),
        part,
        value
      );
    }

    /** Draw one page through the real route. */
    async function render(slug: string): Promise<string> {
      const route = createPublicBlocksPage({
        collections: ["pages"],
        field: "content",
        nextly: t.nextly as never,
        blocks: createBlockResolver(coreBlocks),
        layouts: pageBuilderLayouts({ nextly: t.nextly }),
      });
      const element = (await route.ContentPage({
        params: { slug: [slug] },
      })) as ReactElement;
      return renderToStaticMarkup(element);
    }

    /** What the plugin's reader says the page draws, as component ids. */
    async function partsOf(slug: string) {
      const stored = await t.nextly.findByID({
        collection: "pages",
        id: ids[slug]!,
        depth: 0,
        overrideAccess: true,
      });
      const parts = await effectivePartsFor(stored ?? {}, {
        nextly: t.nextly,
        slugs: SLUGS,
      });
      return {
        header: parts.header.kind === "component" ? parts.header.id : null,
        footer: parts.footer.kind === "component" ? parts.footer.id : null,
      };
    }

    beforeAll(async () => {
      // The app's cached-read function, reading straight through: these
      // tests are about what is drawn, not what it is cached under.
      registerCachedRead(async key => runRegisteredRead(key), true);
      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      ids.siteHeader = await component("site-header", "Site header");
      ids.siteFooter = await component("site-footer", "Site footer");
      ids.promoHeader = await component("promo-header", "Promo header");
      ids.newFooter = await component("new-footer", "New footer");
      ids.draftHeader = await component(
        "draft-header",
        "Draft header",
        "draft"
      );
      await page("about");
      await page("black-friday", { header: ids.promoHeader });
      await page("no-footer", { noFooter: true });
      await page("names-a-draft", { header: ids.draftHeader });
    });

    // Every test starts from the site's saved header and footer, so none
    // depends on what an earlier one changed and each can run alone.
    beforeEach(async () => {
      await setDefault("header", { kind: "component", id: ids.siteHeader });
      await setDefault("footer", { kind: "component", id: ids.siteFooter });
    });

    afterAll(async () => {
      registerCachedRead(async () => undefined, false);
      await t?.destroy();
    });

    it("draws the saved site default for a page that follows it", async () => {
      const html = await render("about");
      expect(regionText(html, "header")).toContain("Site header");
      expect(regionText(html, "footer")).toContain("Site footer");
      expect(await partsOf("about")).toEqual({
        header: ids.siteHeader,
        footer: ids.siteFooter,
      });
    });

    it("draws Black Friday's Promo header with the site's footer", async () => {
      const html = await render("black-friday");
      expect(regionText(html, "header")).toContain("Promo header");
      expect(regionText(html, "footer")).toContain("Site footer");
      expect(await partsOf("black-friday")).toEqual({
        header: ids.promoHeader,
        footer: ids.siteFooter,
      });
    });

    it("draws no footer for a page that chose None, while the site has one", async () => {
      const html = await render("no-footer");
      expect(regionText(html, "header")).toContain("Site header");
      expect(html).not.toContain('data-nextly-region="footer"');
      expect(await partsOf("no-footer")).toEqual({
        header: ids.siteHeader,
        footer: null,
      });
    });

    it("draws the site's header for a page naming a header that is not published", async () => {
      const html = await render("names-a-draft");
      expect(regionText(html, "header")).toContain("Site header");
      expect(html).not.toContain("Draft header");
      expect((await partsOf("names-a-draft")).header).toBe(ids.siteHeader);
    });

    it("draws the new default footer on Black Friday once the site's footer changes", async () => {
      await setDefault("footer", { kind: "component", id: ids.newFooter });
      const html = await render("black-friday");
      expect(regionText(html, "header")).toContain("Promo header");
      expect(regionText(html, "footer")).toContain("New footer");
      expect(regionText(await render("about"), "footer")).toContain(
        "New footer"
      );
      expect((await partsOf("black-friday")).footer).toBe(ids.newFooter);
    });

    it("draws no header on a following page once the site's header is None", async () => {
      await setDefault("header", { kind: "none" });
      const html = await render("about");
      expect(html).not.toContain('data-nextly-region="header"');
      expect(regionText(html, "footer")).toContain("Site footer");
      // A page naming its own header keeps it.
      expect(regionText(await render("black-friday"), "header")).toContain(
        "Promo header"
      );
    });

    it("draws what Settings › General saves as the site's header and footer", async () => {
      const answer = await saveSiteParts(
        new Request("http://site/api/plugins/page-builder/site/parts", {
          method: "PUT",
          body: JSON.stringify({
            header: { kind: "none" },
            footer: { kind: "component", id: ids.newFooter },
          }),
        }),
        {
          self: { collections: {}, singles: {} },
          caller: { can: async () => true },
          logger: { warn: () => {} },
        },
        t.nextly
      );
      expect(answer.status).toBe(200);
      const html = await render("about");
      expect(html).not.toContain('data-nextly-region="header"');
      expect(regionText(html, "footer")).toContain("New footer");
      expect(await partsOf("about")).toEqual({
        header: null,
        footer: ids.newFooter,
      });
    });

    it("refuses a write to the site's part defaults that does not come through the marked write", async () => {
      const before = (await readLayoutSettings(t.nextly, SLUGS)).parts;
      // The Single's own guard, with its sentence: not any failure on the way.
      await expect(
        t.nextly.updateSingle({
          slug: PAGE_BUILDER_SETTINGS_SLUG,
          // Past the version check, so the refusal is the Single's own.
          data: { defaultHeader: ids.promoHeader, _overwrite: true },
          overrideAccess: true,
        })
      ).rejects.toThrow(SETTINGS_WRITE_REFUSAL);
      // And nothing was stored.
      expect((await readLayoutSettings(t.nextly, SLUGS)).parts).toEqual(before);
      expect(before.defaultHeader).not.toBe(ids.promoHeader);
    });

    it("refuses unpublishing or deleting a component the site draws as a part, and lets an unused one go", async () => {
      await expect(
        t.nextly.update({
          collection: COMPONENTS_SLUG,
          id: ids.siteHeader!,
          // Past the version check, so a refusal is the guard's own.
          data: { status: "draft", _overwrite: true },
          overrideAccess: true,
        })
      ).rejects.toThrow(/used as the site's default header/);
      await expect(
        t.nextly.delete({
          collection: COMPONENTS_SLUG,
          id: ids.siteFooter!,
          overrideAccess: true,
        })
      ).rejects.toThrow(/used as the site's default footer/);
      // Neither write landed: the pages following the site still draw both.
      const html = await render("about");
      expect(regionText(html, "header")).toContain("Site header");
      expect(regionText(html, "footer")).toContain("Site footer");
      // The control: a component the site does not name goes.
      const spare = await component("spare-part", "Spare part");
      await expect(
        t.nextly.update({
          collection: COMPONENTS_SLUG,
          id: spare,
          // Past the version check, so a refusal is the guard's own.
          data: { status: "draft", _overwrite: true },
          overrideAccess: true,
        })
      ).resolves.toBeDefined();
    });
  }
);
