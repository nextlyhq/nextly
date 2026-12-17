/**
 * Switching a site to draw its header and footer in code, and back, keeps
 * what it stored: the editor only stops showing the header & footer tools
 * (`header-footer-in-code.ts`), so the site's default header and footer and
 * each page's own choice are there, unchanged, when the site switches back
 * to the Page Builder's.
 *
 * The site is started three times on one database: the Page Builder's header
 * and footer, then code, then the Page Builder's again. Not on SQLite: a start
 * of this harness there builds the plugin's tables afresh.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "../__tests__/site-database-harness";
import { PAGES_SLUG } from "../collections/pages";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  relationId,
  writeSitePartDefault,
} from "../default-layout/store";
import { pageBuilder } from "../plugin";

const SLUGS = { settings: PAGE_BUILDER_SETTINGS_SLUG } as const;

describe.each(getConfiguredTestDialects())(
  "a site switching its header and footer to code and back (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
    });

    /** The site started on `on`, drawing its header and footer as `mode` says. */
    async function startOn(
      on: SiteDatabase,
      mode: "page-builder" | "code"
    ): Promise<TestNextly> {
      await current?.destroy();
      current = await createTestNextly({
        adapter: await adapterOn(on),
        plugins: [
          pageBuilder(mode === "code" ? { siteHeaderFooter: "code" } : {}),
        ],
      });
      return current;
    }

    /** The page's own choice and the site's defaults, as stored. */
    async function stored(t: TestNextly, pageId: string) {
      const page = await t.nextly.find({
        collection: PAGES_SLUG,
        where: { id: { equals: pageId } },
        status: "all",
        limit: 1,
        depth: 0,
        overrideAccess: true,
      });
      const row = page.items[0] as Record<string, unknown> | undefined;
      const { parts } = await readLayoutSettings(t.nextly, SLUGS);
      return {
        header: relationId(row?.header),
        noHeader: row?.noHeader === true,
        footer: relationId(row?.footer),
        noFooter: row?.noFooter === true,
        defaults: parts,
      };
    }

    it.skipIf(dialect === "sqlite")(
      "keeps the site's defaults and each page's own choice through code and back",
      async () => {
        database = await siteDatabase(dialect, "pb_hf_in_code");
        let t = await startOn(database, "page-builder");
        const component = async (title: string, text: string) =>
          t.nextly.create({
            collection: "components",
            data: {
              title,
              slug: title.toLowerCase().replace(/\s+/g, "-"),
              status: "published",
              content: {
                formatVersion: 1,
                kind: "component",
                nodes: [
                  {
                    id: `${title.toLowerCase().replace(/\s+/g, "-")}-h`,
                    type: "core/heading",
                    version: 1,
                    props: { text, level: "h2" },
                  },
                ],
              },
            },
            overrideAccess: true,
          });
        const header = await component("Site header", "Site");
        const footer = await component("Site footer", "Site");
        // The start's own seed has chosen its starter as the site's defaults;
        // the site chooses its own, as an author would.
        for (const part of ["header", "footer"] as const) {
          const made = part === "header" ? header : footer;
          await writeSitePartDefault(
            t.nextly,
            SLUGS,
            await readLayoutSettings(t.nextly, SLUGS),
            part,
            { kind: "component", id: String(made.item.id) }
          );
        }
        const page = await t.nextly.create({
          collection: PAGES_SLUG,
          data: {
            title: "About",
            slug: "about",
            header: String(header.item.id),
            noFooter: true,
          },
          overrideAccess: true,
        });
        const pageId = String(page.item.id);
        const before = await stored(t, pageId);
        expect(before).toEqual({
          header: String(header.item.id),
          noHeader: false,
          footer: null,
          noFooter: true,
          defaults: {
            defaultHeader: String(header.item.id),
            noDefaultHeader: false,
            defaultFooter: String(footer.item.id),
            noDefaultFooter: false,
          },
        });

        t = await startOn(database, "code");
        expect(await stored(t, pageId)).toEqual(before);

        t = await startOn(database, "page-builder");
        expect(await stored(t, pageId)).toEqual(before);
      }
    );
  }
);
