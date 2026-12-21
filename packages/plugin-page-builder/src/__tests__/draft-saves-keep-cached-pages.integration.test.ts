/**
 * The site's cached pages are left alone by a save no visitor can see: a page
 * never published, created, saved, renamed or deleted, and a draft over a
 * published one. A first publish, an unpublish and a live page's delete reach
 * them, as `cached-site-pages.integration.test.ts` holds for every other
 * publish; the route, the recorded tags and the expiry here are that file's.
 *
 * @module __tests__/draft-saves-keep-cached-pages.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { container } from "nextly";
import {
  NextCacheRevalidator,
  registerCachedRead,
  runRegisteredRead,
  type NextCacheModule,
} from "nextly/runtime";
import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pageBuilderContent } from "../page-content";
import { pageBuilderLayouts } from "../page-layouts";
import { pageBuilder } from "../plugin";
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

const SLUG = "cached-page";

const idOf = (created: unknown) =>
  String((created as { item: { id: string | number } }).item.id);

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

/** The tags each cached read was handed, while the page is being rendered. */
let recording: Set<string> | undefined;
/** Every tag the production revalidator asked `next/cache` to expire. */
const expired: string[] = [];
const nextCache: NextCacheModule = {
  revalidateTag: tag => {
    expired.push(tag);
  },
  revalidatePath: () => {},
};

describe.each(getConfiguredTestDialects())(
  "a save no visitor can see leaves the site's cached page alone (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let pageId = "";
    /** The tags the page is cached under, from its last render. */
    let pageTags = new Set<string>();

    const pageDocument = (text: string) => ({
      formatVersion: 1,
      kind: "page",
      nodes: [heading("cached-body", text)],
    });

    /** The page as the docs' route draws it, recording what it is cached under. */
    async function render(): Promise<string> {
      const route = createPublicContentPage({
        ...pageBuilderContent({ nextly: t.nextly as never }),
        pages: {
          collections: ["pages"],
          field: "content",
          nextly: t.nextly as never,
          blocks: createBlockResolver(coreBlocks),
          layouts: pageBuilderLayouts({ nextly: t.nextly as never }),
          siteStyles: {
            read: () => loadSiteStyle({ nextly: t.nextly as never }),
            singles: [SITE_STYLE_SLUG],
          },
        },
      });
      recording = new Set();
      try {
        const element = (await route.ContentPage({
          params: { slug: [SLUG] },
        })) as ReactElement;
        // Drawn to the end, so the reads its parts make are recorded too.
        const { prelude } = await prerender(element);
        const html = await new Response(prelude).text();
        pageTags = recording;
        return html;
      } finally {
        recording = undefined;
      }
    }

    /**
     * The tags `write` expired that the cached page carries, once the write
     * is known to have gone through.
     */
    async function expiredOnPage(
      write: () => Promise<unknown>
    ): Promise<string[]> {
      await render();
      // The page depends on the pages collection as a whole: without this a
      // page carrying nothing would pass every "left alone" below.
      expect([...pageTags]).toContain("nextly:pages");
      expired.length = 0;
      await write();
      return [...new Set(expired)].filter(tag => pageTags.has(tag));
    }

    const createPage = (slug: string, status: "draft" | "published") =>
      t.nextly.create({
        collection: "pages",
        data: { title: slug, slug, content: pageDocument(slug), status },
        overrideAccess: true,
      });

    const updatePage = (
      id: string,
      data: Record<string, unknown>,
      draft = false
    ) =>
      t.nextly.update({
        collection: "pages",
        id,
        data: { ...data, _overwrite: true },
        ...(draft ? { draft: true } : {}),
        overrideAccess: true,
      });

    beforeAll(async () => {
      // The production adapter, over a `next/cache` that records. Registered
      // before boot so the services keep it rather than the no-op default.
      container.registerSingleton(
        "cacheRevalidator",
        () => new NextCacheRevalidator(() => nextCache)
      );
      // The app's cached-read function, as Cache Components registers it:
      // record the tags of a read that succeeded, then answer it.
      registerCachedRead(async (key, tags) => {
        const value = await runRegisteredRead(key);
        for (const tag of tags) recording?.add(tag);
        return value;
      }, true);
      t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      pageId = idOf(
        await t.nextly.create({
          collection: "pages",
          data: {
            title: "Cached",
            slug: SLUG,
            content: pageDocument("Page one"),
            status: "published",
          },
          overrideAccess: true,
        })
      );
      expect(await render()).toContain("Page one");
    });

    afterAll(async () => {
      registerCachedRead(async () => undefined, false);
      await t?.destroy();
    });

    it("a page never published is created, saved, renamed and deleted without reaching it", async () => {
      let id = "";
      expect(
        await expiredOnPage(async () => {
          id = idOf(await createPage("never-live", "draft"));
        }),
        "created"
      ).toEqual([]);
      expect(
        await expiredOnPage(() => updatePage(id, { title: "Again" })),
        "saved"
      ).toEqual([]);
      expect(
        await expiredOnPage(() => updatePage(id, { slug: "never-live-two" })),
        "renamed"
      ).toEqual([]);
      expect(
        await expiredOnPage(() =>
          t.nextly.delete({ collection: "pages", id, overrideAccess: true })
        ),
        "deleted"
      ).toEqual([]);
    });

    it("a draft over a published page is saved without reaching it", async () => {
      expect(
        await expiredOnPage(() =>
          updatePage(pageId, { title: "Not yet" }, true)
        )
      ).toEqual([]);
    });

    it("a page's first publish, its unpublish and a live page's delete each reach it", async () => {
      const id = idOf(await createPage("goes-live", "draft"));
      expect(
        await expiredOnPage(() => updatePage(id, { status: "published" })),
        "published"
      ).toContain("nextly:pages");
      expect(
        await expiredOnPage(() => updatePage(id, { status: "draft" })),
        "unpublished"
      ).toContain("nextly:pages");
      const live = idOf(await createPage("live-then-gone", "published"));
      expect(
        await expiredOnPage(() =>
          t.nextly.delete({
            collection: "pages",
            id: live,
            overrideAccess: true,
          })
        ),
        "deleted"
      ).toContain("nextly:pages");
    });
  }
);
