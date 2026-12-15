/**
 * Design changes wait for Publish, on each database: a Design edit, and an
 * import with everything a file brings, leave a published page's CSS as it
 * was until they are published, two people
 * publishing the same value are told who changed it, and a site stored
 * before design changes waited reads as published with nothing waiting.
 *
 * Every write goes through the Site Style Single as it runs on the site
 * (its hooks, guards and validation), and every read through the loaders a
 * published page and the editor use.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { compileSiteSheet, resolveSiteTokens } from "@nextlyhq/blocks-engine";
import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import { siteSheet, type SiteStyleData } from "../site-style";
import {
  designChangesStore,
  discardDesignChanges,
  publishDesignChanges,
  type DesignChangesDirectApi,
} from "../site-style-changes-route";
import { designChangeList, designChangeMark } from "../site-style-drafts";
import { loadSiteStyle } from "../site-style-load";
import {
  readStoredSiteStyleVersioned,
  SITE_STYLE_SLUG,
} from "../site-style-storage";

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});

/** The custom property the brand color is written under on every page. */
const BRAND = "--site-brand";

/** A color an import adds, and the text style of the file that names it. */
const ACCENT = {
  id: "accent",
  name: "color.accent",
  label: "Accent",
  kind: "color",
  values: { light: "#f97317" },
};
const LEAD = {
  id: "ts-lead",
  slug: "lead",
  label: "Lead",
  orderIndex: 0,
  role: "text",
  styles: {
    base: { base: { fontSize: "2.731rem", color: { $token: "accent" } } },
  },
};
const IMPORTED = { tokens: [brand("#1d4ed8"), ACCENT] };

/**
 * An import of a file that replaces the brand color, adds a color and a text
 * style, and has Heading 2 follow that style: the writes the Design panel
 * makes for it, in its order, each the whole section it changes.
 */
const IMPORT_WRITES: readonly Record<string, unknown>[] = [
  { tokens: IMPORTED },
  { classes: [LEAD] },
  { tokens: { ...IMPORTED, siteText: { h2: { textStyle: LEAD.id } } } },
];

/** What a visitor's page is drawn over where the site stores nothing. */
const HOST_DEFAULTS = {
  breakpoints: { viewport: [{ id: "base", label: "Desktop" }], container: [] },
} satisfies SiteStyleData;

describe.each(getConfiguredTestDialects())(
  "design changes wait for Publish (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** A site that published its brand color, written as the server. */
    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      await current.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: { tokens: [brand("#2563eb")] }, _overwrite: true },
        overrideAccess: true,
      });
      return current;
    }

    const api = (t: TestNextly) =>
      t.nextly as unknown as DesignChangesDirectApi;

    /** The site's CSS a published page is served, or Preview's with `draft`. */
    async function pageCss(t: TestNextly, draft = false): Promise<string> {
      const sheet = siteSheet(
        await loadSiteStyle({ nextly: t.nextly as never, draft })
      );
      return compileSiteSheet(
        { ...sheet, tokens: resolveSiteTokens(sheet.tokens) },
        {}
      ).css;
    }

    /** A Design write by `who`, through the Single, onto the version read. */
    async function edit(
      t: TestNextly,
      sections: Record<string, unknown>,
      who: string
    ) {
      const { rev } = await readStoredSiteStyleVersioned({
        nextly: t.nextly as never,
        overrideAccess: true,
      });
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          ...sections,
          ...(rev === undefined ? {} : { _rev: rev }),
        },
        overrideAccess: true,
        user: { id: who },
      } as never);
    }

    /** A Design edit of the brand color, by `who`. */
    const editBrand = (t: TestNextly, light: string, who: string) =>
      edit(t, { tokens: { tokens: [brand(light)] } }, who);

    /** The CSS on the published page at `slug`, as a visitor is sent it. */
    async function servedCss(t: TestNextly, slug: string): Promise<string> {
      const route = createPublicBlocksPage({
        collections: ["pages"],
        field: "content",
        nextly: t.nextly as never,
        blocks: createBlockResolver(coreBlocks),
        styleContext: { breakpoints: HOST_DEFAULTS.breakpoints },
        siteStyles: {
          read: () =>
            loadSiteStyle({ nextly: t.nextly, defaults: HOST_DEFAULTS }),
          singles: [SITE_STYLE_SLUG],
        },
      });
      const element = (await route.ContentPage({
        params: { slug: [slug] },
      })) as ReactElement;
      const stream = await renderToReadableStream(element, {
        onError(error) {
          throw error;
        },
      });
      await stream.allReady;
      const html = await new Response(stream).text();
      return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
        .map(match => match[1])
        .join("\n");
    }

    /** The list "Publish design changes" shows now, as the editor sends it. */
    async function listNow(t: TestNextly) {
      const { stored, changes } = await readStoredSiteStyleVersioned({
        nextly: t.nextly as never,
        overrideAccess: true,
      });
      return designChangeList(stored, changes).map(designChangeMark);
    }

    const setup = (t: TestNextly, who: string) => ({
      store: designChangesStore(SITE_STYLE_SLUG, { id: who }, api(t)),
      by: who,
      names: async (ids: readonly string[]) =>
        new Map(ids.map(id => [id, id === "ana" ? "Ana Ruiz" : "Ben Ito"])),
      defaults: undefined,
    });

    const post = (body: unknown) =>
      new Request("http://site.test/changes", {
        method: "POST",
        body: JSON.stringify(body),
      });

    it("leaves a published page's CSS as it was after a Design edit, and changes it once published", async () => {
      const t = await boot();
      const before = await pageCss(t);
      expect(before).toContain(`${BRAND}:#2563eb`);

      await editBrand(t, "#1d4ed8", "ana");

      // Visitors get what was published; Preview draws the edit.
      expect(await pageCss(t)).toBe(before);
      expect(await pageCss(t, true)).toContain(`${BRAND}:#1d4ed8`);

      const response = await publishDesignChanges(
        post({ changes: await listNow(t) }),
        setup(t, "ana")
      );
      expect(response.status).toBe(200);

      expect(await pageCss(t)).toContain(`${BRAND}:#1d4ed8`);
      expect(await listNow(t)).toEqual([]);
    });

    it("keeps an import as design changes: a published page's CSS stays as it was after each of its writes, and changes once they are published", async () => {
      const t = await boot();
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Welcome",
          slug: "welcome",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "title",
                type: "core/heading",
                version: 1,
                props: { text: "Welcome", level: "h2" },
              },
            ],
          },
          status: "published",
        },
        overrideAccess: true,
      });
      const before = await servedCss(t, "welcome");
      expect(before).toContain("#2563eb");

      for (const sections of IMPORT_WRITES) {
        await edit(t, sections, "ana");
        expect(
          await servedCss(t, "welcome"),
          `after ${JSON.stringify(sections)}`
        ).toBe(before);
      }
      // All of it waits, each value on the list "Publish design changes" shows.
      expect((await listNow(t)).map(change => change.key).sort()).toEqual([
        "style:ts-lead",
        "text:h2",
        "token:accent",
        "token:brand",
      ]);
      // CONTROL: Preview draws the import, so it did reach the site.
      expect(await pageCss(t, true)).toContain(`${BRAND}:#1d4ed8`);

      const response = await publishDesignChanges(
        post({ changes: await listNow(t) }),
        setup(t, "ana")
      );
      expect(response.status).toBe(200);

      const after = await servedCss(t, "welcome");
      // The replaced color, the added one and the text style the heading
      // now follows are all on the page.
      for (const value of ["#1d4ed8", "#f97317", "2.731rem"]) {
        expect(before, value).not.toContain(value);
        expect(after, value).toContain(value);
      }
      expect(await listNow(t)).toEqual([]);
    });

    it("refuses the later publish of a value someone else changed and published, saying who", async () => {
      const t = await boot();
      // Ben drafts his color and opens the list.
      await editBrand(t, "#bbbbbb", "ben");
      const bensList = await listNow(t);
      // Ana changes the same color and publishes it.
      await editBrand(t, "#aaaaaa", "ana");
      await publishDesignChanges(
        post({ changes: await listNow(t) }),
        setup(t, "ana")
      );

      await expect(
        publishDesignChanges(post({ changes: bensList }), setup(t, "ben"))
      ).rejects.toMatchObject({
        code: "CONFLICT",
        publicMessage:
          "Brand color was changed by Ana Ruiz after you opened this list, so nothing was published. Open the list again to see the change.",
      });
      // Ana's value stays live.
      expect(await pageCss(t)).toContain(`${BRAND}:#aaaaaa`);
    });

    it("discards one change back to the published value", async () => {
      const t = await boot();
      await editBrand(t, "#1d4ed8", "ana");
      await discardDesignChanges(
        post({ changes: await listNow(t) }),
        setup(t, "ana")
      );

      expect(await pageCss(t, true)).toContain(`${BRAND}:#2563eb`);
      expect(await listNow(t)).toEqual([]);
    });

    it("reads the values a site stored before design changes waited as published, with nothing waiting", async () => {
      // The record as an earlier release left it: its sections, written as
      // the server, and no design changes stored at all.
      const t = await boot();
      const { stored, changes } = await readStoredSiteStyleVersioned({
        nextly: t.nextly as never,
        overrideAccess: true,
      });

      expect(changes.pending).toEqual({});
      expect(designChangeList(stored, changes)).toEqual([]);
      expect(await pageCss(t)).toContain(`${BRAND}:#2563eb`);
      expect(await pageCss(t)).toBe(await pageCss(t, true));
      // And the record keeps working from there: the first Design edit after
      // the upgrade waits, and the site still serves what it published.
      await editBrand(t, "#1d4ed8", "ana");
      expect((await listNow(t)).map(change => change.key)).toEqual([
        "token:brand",
      ]);
      expect(await pageCss(t)).toContain(`${BRAND}:#2563eb`);
    });
  }
);
