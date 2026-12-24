/**
 * Two people changing the site's screen sizes at once, each from the list
 * they opened, through the route Settings saves them by.
 *
 * The list is stored whole. A save made from an older list used to take out
 * what someone else had added since, with nothing said to either of them, and
 * a confirmed removal would have stripped the pages' styles under it too. A
 * save now names the list it was made from, so only what its author changed
 * is changed, a size both changed is refused, and one naming no such list
 * can't take a size out. On every configured dialect.
 *
 * @module __tests__/screen-sizes-two-editors.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";
import type { SiteStyleData } from "../site-style";
import {
  SITE_SETTINGS_WRITE_CONTEXT,
  SITE_STYLE_SLUG,
} from "../site-style-storage";
import { readStoredJson } from "../stored-json";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

const TABLET = { id: "tablet", label: "Tablet", maxWidth: 900 };
const MOBILE = { id: "mobile", label: "Mobile", maxWidth: 600 };
const LARGE = { id: "large", label: "Large", maxWidth: 1400 };

type Size = typeof TABLET;
const setOf = (...viewport: Size[]) => ({ viewport, container: [] });

describe.each(getConfiguredTestDialects())(
  "two people changing the screen sizes (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** A site storing Tablet and Mobile, and someone who may change them. */
    async function boot(siteStyle?: SiteStyleData) {
      const t = await createTestNextly({
        dialect,
        plugins: [pageBuilder(siteStyle === undefined ? {} : { siteStyle })],
        seedPublic: true,
      });
      current = t;
      const owner = await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      if (siteStyle === undefined) {
        await t.nextly.updateSingle({
          slug: SITE_STYLE_SLUG,
          data: { breakpoints: setOf(TABLET, MOBILE), _overwrite: true },
          overrideAccess: true,
          context: { ...SITE_SETTINGS_WRITE_CONTEXT },
        });
      }
      const token = await signAccessToken(
        buildClaims({
          userId: owner.item.id,
          email: owner.item.email,
          name: "Owner",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      /** A save as Settings sends one, through the real dispatcher. */
      const save = async (body: unknown) => {
        const path = [
          "plugins",
          ...PAGE_BUILDER_PLUGIN_NAME.split("/"),
          "site",
          "breakpoints",
        ];
        const response = await createDynamicHandlers().POST(
          new Request(`${ORIGIN}/api/${path.join("/")}`, {
            method: "POST",
            headers: {
              cookie: `nextly_session=${token}; nextly_csrf=${CSRF}`,
              "x-csrf-token": CSRF,
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({ params: path }) }
        );
        const text = await response.text();
        return {
          status: response.status,
          text,
          item: (JSON.parse(text) as { item?: Record<string, unknown> }).item,
        };
      };
      /** The list as the site stores it, or `null` where it stores none. */
      const stored = async () => {
        const doc = (await t.nextly.findSingle({
          slug: SITE_STYLE_SLUG,
          overrideAccess: true,
        })) as Record<string, unknown>;
        return readStoredJson(doc.breakpoints) as {
          viewport: Size[];
          container: Size[];
        } | null;
      };
      return { t, save, stored };
    }

    /** What both people opened. */
    const opened = setOf(TABLET, MOBILE);
    const phone = { ...MOBILE, label: "Phone" };

    it("keeps a size one adds when the other, from the older list, renames another", async () => {
      const { save, stored } = await boot();
      const first = await save({
        breakpoints: setOf(LARGE, TABLET, MOBILE),
        base: opened,
      });
      expect(first.status).toBe(200);

      const second = await save({
        breakpoints: setOf(TABLET, phone),
        base: opened,
      });

      expect(second.status, second.text).toBe(200);
      expect((await stored())?.viewport).toEqual(
        expect.arrayContaining([LARGE, TABLET, phone])
      );
      expect((await stored())?.viewport).toHaveLength(3);
      // What it answers is what is stored, the other's size included.
      expect(second.item?.breakpoints).toEqual(await stored());
      // And what it replaced, their size included, for undoing it alone.
      expect(second.item?.replaced).toEqual(setOf(LARGE, TABLET, MOBILE));
    });

    it.each([
      [
        "one renames a size the other gave a new width",
        setOf({ ...TABLET, maxWidth: 1000 }, MOBILE),
        setOf({ ...TABLET, label: "iPad" }, MOBILE),
        "Tablet",
      ],
      [
        "each adds a size of the same width",
        setOf(LARGE, TABLET, MOBILE),
        setOf({ ...LARGE, id: "wide", label: "Wide" }, TABLET, MOBILE),
        "Large",
      ],
      [
        "both give one size a different width",
        setOf({ ...TABLET, maxWidth: 1000 }, MOBILE),
        setOf({ ...TABLET, maxWidth: 800 }, MOBILE),
        "Tablet",
      ],
      [
        "one removes a size the other changed",
        setOf({ ...TABLET, maxWidth: 1000 }, MOBILE),
        setOf(MOBILE),
        "Tablet",
      ],
      [
        "both add a size of one name at different widths",
        setOf(LARGE, TABLET, MOBILE),
        setOf({ ...LARGE, maxWidth: 1600 }, TABLET, MOBILE),
        "Large",
      ],
    ])(
      "refuses the later save where %s, naming it and storing nothing",
      async (_, theirs, mine, name) => {
        const { save, stored } = await boot();
        await save({ breakpoints: theirs, base: opened });
        const before = await stored();

        const refused = await save({ breakpoints: mine, base: opened });

        expect(refused.status).toBe(409);
        expect(refused.text).toContain(name);
        expect(await stored()).toEqual(before);
      }
    );

    it("keeps the last size where each of two people removes one of the two", async () => {
      const { save, stored } = await boot();
      expect(
        (await save({ breakpoints: setOf(MOBILE), base: opened })).status
      ).toBe(200);
      const refused = await save({ breakpoints: setOf(TABLET), base: opened });
      expect(refused.status).toBe(400);
      expect(refused.text).toContain("Keep at least one");
      expect((await stored())?.viewport).toEqual([MOBILE]);
    });

    it("takes the same change made by both as one", async () => {
      const { save, stored } = await boot();
      const same = { breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened };
      expect((await save(same)).status).toBe(200);
      expect((await save(same)).status).toBe(200);
      expect((await stored())?.viewport).toEqual([LARGE, TABLET, MOBILE]);
    });

    /** A published page with a value under Large and one under Mobile. */
    async function styledPage(t: TestNextly) {
      const page = await t.nextly.create({
        collection: "pages",
        data: {
          title: "Home",
          slug: "home",
          status: "published",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "h",
                type: "core/heading",
                version: 1,
                props: { text: "Hi", level: 2 },
                styles: {
                  base: {
                    large: { color: "#111111" },
                    mobile: { color: "#222222" },
                  },
                },
              },
            ],
          },
        },
        overrideAccess: true,
      });
      /** The sizes the page holds values under now. */
      return async () => {
        const row = (await t.nextly.findByID({
          collection: "pages",
          id: page.item.id,
          overrideAccess: true,
        })) as { content: unknown };
        const content = readStoredJson(row.content) as {
          nodes: { styles?: { base?: Record<string, unknown> } }[];
        };
        return Object.keys(content.nodes[0]?.styles?.base ?? {}).sort();
      };
    }

    it("removes only what its author removed, and leaves the other's size its pages' styles", async () => {
      const { t, save, stored } = await boot();
      await save({ breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened });
      const held = await styledPage(t);
      const body = { breakpoints: setOf(TABLET), base: opened };

      // What the person is shown before confirming names Mobile alone.
      const shown = await save({ ...body, dryRun: true });
      expect(shown.item?.removed).toMatchObject([{ id: "mobile" }]);
      expect(shown.item?.removed).toHaveLength(1);
      const done = await save({
        ...body,
        confirmRemoval: true,
        version: shown.item?.version,
      });

      expect(done.status, done.text).toBe(200);
      expect((await stored())?.viewport).toEqual(
        expect.arrayContaining([LARGE, TABLET])
      );
      expect((await stored())?.viewport).toHaveLength(2);
      expect(await held()).toEqual(["large"]);
    });

    it("asks again where the list changed between the question and the answer, removing nothing yet", async () => {
      const { t, save, stored } = await boot();
      const held = await styledPage(t);
      const body = { breakpoints: setOf(TABLET), base: opened };
      const first = await save({ ...body, dryRun: true });
      // Someone adds Large while the question is on screen.
      await save({ breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened });
      const before = await stored();

      const late = await save({
        ...body,
        confirmRemoval: true,
        version: first.item?.version,
      });
      expect(late.status).toBe(409);
      expect(late.text).toContain("Check again before removing them.");
      expect(await stored()).toEqual(before);
      expect(await held()).toEqual(["large", "mobile"]);

      // The same draft, asked again, is worked out on the list as it is now.
      const again = await save({ ...body, dryRun: true });
      expect(again.item?.removed).toMatchObject([{ id: "mobile" }]);
      expect(again.item?.version).not.toBe(first.item?.version);
      const done = await save({
        ...body,
        confirmRemoval: true,
        version: again.item?.version,
      });
      expect(done.status, done.text).toBe(200);
      expect(await held()).toEqual(["large"]);
    });

    it("takes out no page's styles where the removal is refused, at the question and at the answer", async () => {
      const { t, save, stored } = await boot();
      const held = await styledPage(t);
      // Mobile is wider than when this person opened the list.
      await save({
        breakpoints: setOf(TABLET, { ...MOBILE, maxWidth: 700 }),
        base: opened,
      });
      const before = await stored();
      const body = { breakpoints: setOf(TABLET), base: opened };
      const current = await save({ breakpoints: before, dryRun: true });

      for (const step of [
        { dryRun: true },
        { confirmRemoval: true, version: current.item?.version },
      ]) {
        const refused = await save({ ...body, ...step });
        expect(refused.status).toBe(409);
        expect(refused.text).toContain("Mobile");
      }
      expect(await stored()).toEqual(before);
      expect(await held()).toEqual(["large", "mobile"]);
    });

    it("merges onto the code's sizes while the site stores none of its own", async () => {
      const { save, stored } = await boot({ breakpoints: opened });
      expect(await stored()).toBeNull();
      await save({ breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened });
      await save({ breakpoints: setOf(TABLET, phone), base: opened });
      expect((await stored())?.viewport).toHaveLength(3);
    });

    it("stores both of two saves sent at the same moment", async () => {
      const { save, stored } = await boot();
      const answers = await Promise.all([
        save({ breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened }),
        save({ breakpoints: setOf(TABLET, phone), base: opened }),
      ]);
      expect(answers.map(answer => answer.status)).toEqual([200, 200]);
      const { viewport } = (await stored()) ?? { viewport: [] };
      expect(viewport).toEqual(expect.arrayContaining([LARGE, TABLET, phone]));
      expect(viewport).toHaveLength(3);
    });

    describe("a save that names no list it was made from", () => {
      it.each([
        ["a save", {}],
        ["a dry run", { dryRun: true }],
        ["a confirmed removal", { confirmRemoval: true, version: "1" }],
      ])("is refused, as %s, where it would take a size out", async (_, as) => {
        // An editor open since before saves named one, or a caller of its own.
        const { t, save, stored } = await boot();
        const held = await styledPage(t);
        await save({ breakpoints: setOf(LARGE, TABLET, MOBILE) });
        const before = await stored();
        expect(before?.viewport).toEqual([LARGE, TABLET, MOBILE]);

        const refused = await save({
          breakpoints: setOf(TABLET, phone),
          ...as,
        });

        expect(refused.status).toBe(400);
        expect(refused.text).toContain('"path":"base"');
        expect(refused.text).toContain("remove or change");
        expect(refused.text).toContain("Large");
        expect(await stored()).toEqual(before);
        expect(await held()).toEqual(["large", "mobile"]);
      });

      it("removes the size once it names the list, and clears the stored list without one", async () => {
        const { save, stored } = await boot();
        const removed = await save({
          breakpoints: setOf(TABLET),
          base: await stored(),
        });
        expect(removed.status, removed.text).toBe(200);
        expect((await stored())?.viewport).toEqual([TABLET]);
        expect((await save({ breakpoints: null })).status).toBe(200);
        expect(await stored()).toBeNull();
      });
    });
  }
);
