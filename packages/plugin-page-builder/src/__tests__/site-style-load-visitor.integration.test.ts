/**
 * The site style a published page is drawn with, loaded for a signed-out
 * visitor through the site's own shared instance, which checks permissions.
 *
 * Every published page compiles the stored tokens, fonts, classes and
 * breakpoints into the CSS a visitor is served, so both loaders read them as
 * the server. The Single itself stays closed: the same handle reading it
 * directly, with nobody named, is refused.
 */

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { requireNextly } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import { loadSiteStyle } from "../site-style-load";
import {
  loadSiteStyleVersioned,
  SITE_STYLE_SLUG,
  type SiteStyleReader,
} from "../site-style-storage";

const TOKENS = {
  tokens: [
    {
      id: "brand",
      name: "brand",
      kind: "color",
      values: { light: "#123456" },
    },
  ],
};
const CLASSES = [
  { id: "c1", slug: "card", orderIndex: 0, styles: { base: {} } },
];

describe.each(getConfiguredTestDialects())(
  "the site style loaded for a signed-out visitor (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      await current.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { tokens: TOKENS, classes: CLASSES, _overwrite: true },
        overrideAccess: true,
      });
      return current;
    }

    /** The site's own shared instance, as a published route is handed it. */
    const shared = (): SiteStyleReader =>
      requireNextly() as unknown as SiteStyleReader;

    it("the package root's loadSiteStyle returns the stored style", async () => {
      await boot();

      const style = await loadSiteStyle({ nextly: shared() });

      expect(style.tokens?.tokens.map(token => token.name)).toContain("brand");
      expect(style.classes?.map(named => named.slug)).toContain("card");
    });

    it("loadSiteStyleVersioned returns the stored style and its version", async () => {
      await boot();

      const { style, rev } = await loadSiteStyleVersioned({
        nextly: shared(),
      });

      expect(style.tokens?.tokens.map(token => token.name)).toContain("brand");
      expect(style.classes?.map(named => named.slug)).toContain("card");
      expect(rev).toEqual(expect.any(String));
    });

    it("leaves the Single closed: the same handle reading it directly is refused", async () => {
      await boot();

      const refused = await shared()
        .findSingle({ slug: SITE_STYLE_SLUG })
        .then(
          () => "read",
          (error: unknown) => (error as { code?: unknown }).code
        );

      expect(refused).toBe("AUTH_REQUIRED");
    });
  }
);
