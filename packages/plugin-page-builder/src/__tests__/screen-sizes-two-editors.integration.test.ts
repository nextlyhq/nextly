/**
 * Two people changing the site's screen sizes at once, each from the list
 * they opened, through the route Settings saves them by.
 *
 * The list is stored whole. A save made from an older list used to take out
 * what someone else had added since, with nothing said to either of them, and
 * a confirmed removal would have stripped the pages' styles under it too. A
 * save now names the list it was made from, so only what its author changed
 * is changed, and a change to the same size is refused. On every configured
 * dialect.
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
    });

    it("keeps both changes to one size where they are of different things", async () => {
      const { save, stored } = await boot();
      await save({
        breakpoints: setOf({ ...TABLET, maxWidth: 1000 }, MOBILE),
        base: opened,
      });
      const second = await save({
        breakpoints: setOf({ ...TABLET, label: "iPad" }, MOBILE),
        base: opened,
      });
      expect(second.status, second.text).toBe(200);
      expect((await stored())?.viewport).toEqual([
        { id: "tablet", label: "iPad", maxWidth: 1000 },
        MOBILE,
      ]);
    });

    it.each([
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

    it("takes the same change made by both as one", async () => {
      const { save, stored } = await boot();
      const same = { breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened };
      expect((await save(same)).status).toBe(200);
      expect((await save(same)).status).toBe(200);
      expect((await stored())?.viewport).toEqual([LARGE, TABLET, MOBILE]);
    });

    it("removes only what its author removed, and leaves the other's size its pages' styles", async () => {
      const { t, save, stored } = await boot();
      await save({ breakpoints: setOf(LARGE, TABLET, MOBILE), base: opened });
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
      const body = { breakpoints: setOf(TABLET), base: opened };

      // What the person is shown before confirming names Mobile alone.
      const shown = await save({ ...body, dryRun: true });
      expect(shown.item?.removed).toMatchObject([{ id: "mobile" }]);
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
      const after = (await t.nextly.findByID({
        collection: "pages",
        id: page.item.id,
        overrideAccess: true,
      })) as { content: unknown };
      expect(JSON.stringify(readStoredJson(after.content))).toContain(
        '"large":{"color":"#111111"}'
      );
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

    it("stores a list sent with no list it was made from as it is, as before", async () => {
      // A caller of the route that names none means the list it sends.
      const { save, stored } = await boot();
      await save({ breakpoints: setOf(LARGE, TABLET, MOBILE) });
      expect((await save({ breakpoints: setOf(TABLET, MOBILE) })).status).toBe(
        200
      );
      expect((await stored())?.viewport).toEqual([TABLET, MOBILE]);
    });
  }
);
