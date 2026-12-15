/**
 * Design changes wait for Publish, on each database: a Design edit leaves a
 * published page's CSS as it was until it is published, two people
 * publishing the same value are told who changed it, and a site stored
 * before design changes waited reads as published with nothing waiting.
 *
 * Every write goes through the Site Style Single as it runs on the site
 * (its hooks, guards and validation), and every read through the loaders a
 * published page and the editor use.
 */
import { compileSiteSheet, resolveSiteTokens } from "@nextlyhq/blocks-engine";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import { siteSheet } from "../site-style";
import {
  designChangesStore,
  discardDesignChanges,
  publishDesignChanges,
  type DesignChangesDirectApi,
} from "../site-style-changes-route";
import { designChangeList } from "../site-style-drafts";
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

    /** A Design edit of the brand color, by `who`, through the Single. */
    async function editBrand(t: TestNextly, light: string, who: string) {
      const { rev } = await readStoredSiteStyleVersioned({
        nextly: t.nextly as never,
        overrideAccess: true,
      });
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: { tokens: [brand(light)] },
          ...(rev === undefined ? {} : { _rev: rev }),
        },
        overrideAccess: true,
        user: { id: who },
      } as never);
    }

    /** The list "Publish design changes" shows now, as the editor sends it. */
    async function listNow(t: TestNextly) {
      const { stored, changes } = await readStoredSiteStyleVersioned({
        nextly: t.nextly as never,
        overrideAccess: true,
      });
      return designChangeList(stored, changes).map(
        ({ key, before, after }) => ({ key, before, after })
      );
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
      const [change] = await listNow(t);

      await discardDesignChanges(
        post({ changes: [{ key: change?.key, after: change?.after }] }),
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
