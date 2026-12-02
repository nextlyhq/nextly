/**
 * Page Builder pages in the site's sitemap, on every configured dialect, with
 * both plugins installed as a site installs them: each published page is
 * listed at its public address in each language it is published in, and a
 * draft is not; the sitemap follows a publish, an unpublish and a delete; a
 * page is refused an address an entry of the site already holds, in the
 * editor's words; and a site's first start with pages listed records them
 * without refusing anything, an entry already at a page's address keeping it.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { pageBuilder } from "@nextlyhq/plugin-page-builder";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, languageAddressOf, text } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { catchUp, lastCatchUp } from "../address-record/catch-up";
import {
  forgetRecord,
  recordedRows,
} from "../address-record/__tests__/record-tables";
import { seoPlugin } from "../plugin";

const SITE = "https://acme.example";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect, languages?: string[]) {
  current = await createTestNextly({
    dialect,
    ...(languages === undefined
      ? {}
      : {
          localization: {
            locales: languages,
            defaultLocale: languages[0] ?? "en",
          },
        }),
    // The site names no types, so SEO reaches every one, the pages among
    // them.
    plugins: [pageBuilder(), seoPlugin({ baseUrl: SITE })],
    // A type of the site's own, listed today: the control that shows the
    // sitemap is served and lists pages, so a missing page is missing.
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        access: { read: () => true },
        fields: [text({ name: "title" }), text({ name: "slug" })],
        publicAddress: "/blog/{slug}",
      }),
      // A type of the site's own served at the root, as the pages are.
      defineCollection({
        slug: "landings",
        status: true,
        access: { read: () => true },
        fields: [text({ name: "title" }), text({ name: "slug" })],
        publicAddress: "/{slug}",
      }),
    ],
    seedPublic: true,
  } as never);
  await lastCatchUp();
  return current;
}

/** A page with one heading, in `status`. */
async function page(
  t: TestNextly,
  title: string,
  slug: string,
  status: "published" | "draft",
  locale?: string
): Promise<string> {
  const created = await t.nextly.create({
    collection: "pages",
    data: {
      title,
      slug,
      content: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: `${slug}-heading`,
            type: "core/heading",
            version: 1,
            props: { text: title, level: "h1" },
          },
        ],
      },
      status,
    },
    ...(locale === undefined ? {} : { locale }),
    overrideAccess: true,
  } as never);
  return String((created as { item: { id: string | number } }).item.id);
}

/** The `<loc>` of every page the sitemap lists, in order. */
async function listed(): Promise<string[]> {
  const response = await createDynamicHandlers().GET(
    new Request("http://localhost/admin/api/sitemap.xml"),
    { params: Promise.resolve({ params: ["sitemap.xml"] }) }
  );
  expect(response.status).toBe(200);
  const body = await response.text();
  return [...body.matchAll(/<url><loc>([^<]*)<\/loc>/g)].map(m => m[1] ?? "");
}

/** The address `path`, kept in `locale`, is served at. */
async function served(path: string, locale: string): Promise<string> {
  const address = await languageAddressOf(path, locale);
  if (address.status !== "resolved") throw new Error(`no address for ${path}`);
  return address.path;
}

describe.each(getConfiguredTestDialects())(
  "Page Builder pages in the sitemap (%s)",
  dialect => {
    it("lists each published page at its address, and no draft", async () => {
      const t = await boot(dialect);
      await page(t, "About", "about", "published");
      await page(t, "Services", "services", "published");
      await page(t, "Soon", "soon", "draft");
      await t.nextly.create({
        collection: "posts",
        data: { title: "Hello", slug: "hello", status: "published" },
        overrideAccess: true,
      } as never);

      const locs = await listed();
      expect(locs).toEqual(
        expect.arrayContaining([
          `${SITE}/blog/hello`,
          `${SITE}/about`,
          `${SITE}/services`,
        ])
      );
      expect(locs).not.toContain(`${SITE}/soon`);
    });

    it("lists a page in each language it is published in", async () => {
      const t = await boot(dialect, ["en", "de"]);
      const id = await page(t, "About", "about", "published", "en");
      await t.nextly.update({
        collection: "pages",
        id,
        data: {
          title: "Über uns",
          slug: "ueber-uns",
          status: "published",
          _overwrite: true,
        },
        locale: "de",
        overrideAccess: true,
      } as never);

      // Each at its address in its language, as the site's language rule
      // forms it for every type.
      const locs = await listed();
      expect(locs).toEqual(
        expect.arrayContaining([
          `${SITE}${await served("/about", "en")}`,
          `${SITE}${await served("/ueber-uns", "de")}`,
        ])
      );
      expect(await served("/ueber-uns", "de")).toBe("/de/ueber-uns");
    });

    it("follows a publish, an unpublish and a delete on the next read", async () => {
      const t = await boot(dialect);
      const id = await page(t, "Services", "services", "published");
      expect(await listed()).toContain(`${SITE}/services`);

      const set = (status: string) =>
        t.nextly.update({
          collection: "pages",
          id,
          data: { status, _overwrite: true },
          overrideAccess: true,
        } as never);
      await set("draft");
      expect(await listed()).not.toContain(`${SITE}/services`);
      await set("published");
      expect(await listed()).toContain(`${SITE}/services`);

      await t.nextly.delete({
        collection: "pages",
        id,
        overrideAccess: true,
      } as never);
      expect(await listed()).not.toContain(`${SITE}/services`);
    });

    it("refuses a page the address an entry of the site holds, in words the editor shows", async () => {
      const t = await boot(dialect);
      await t.nextly.create({
        collection: "landings",
        data: { title: "About", slug: "about", status: "published" },
        overrideAccess: true,
      } as never);

      const refused: unknown = await page(
        t,
        "About",
        "about",
        "published"
      ).then(
        () => null,
        (error: unknown) => error
      );
      expect(refused).toMatchObject({
        statusCode: 409,
        publicMessage:
          "/about (en) is already the address of another page. Choose another address for this entry.",
      });
      // Nothing was saved: the page's save rolled back whole.
      const { items } = (await t.nextly.find({
        collection: "pages",
        overrideAccess: true,
      } as never)) as { items: unknown[] };
      expect(items).toEqual([]);
    });

    it("records a site's pages at its first start, an entry keeping its address and nothing refused", async () => {
      const t = await boot(dialect);
      // A site as it was before its pages had addresses the record kept: an
      // entry at /about, then a page at the same address, which nothing
      // recorded refused.
      await t.nextly.create({
        collection: "landings",
        data: { title: "About", slug: "about", status: "published" },
        overrideAccess: true,
      } as never);
      await forgetRecord();
      // Some databases keep creation times to the second: the page is made
      // in a later one, so which is older is beyond doubt.
      await new Promise(resolve => setTimeout(resolve, 1_100));
      const clashing = await page(t, "About", "about", "published");
      const services = await page(t, "Services", "services", "published");
      await forgetRecord();

      const report = await catchUp();

      const held = await recordedRows();
      expect(held["en|/services"]).toBe(`pages:${services}`);
      expect(held["en|/about"]).toMatch(/^landings:/);
      // The page that lost its address is reported, never refused.
      expect(report.lost).toEqual([
        expect.objectContaining({
          holder: expect.objectContaining({
            collection: "pages",
            id: clashing,
          }),
        }),
      ]);
      const locs = await listed();
      expect(locs).toContain(`${SITE}/services`);
      expect(locs.filter(loc => loc === `${SITE}/about`)).toHaveLength(1);
    });

    // Once the homepage can be chosen: it is listed at its language's home
    // root, never at its own slug, and the sitemap follows a new choice.
    it.todo("lists the homepage at / and /de, and not at its own address");
    it.todo("follows a publish, an unpublish, a delete and a new homepage");
  }
);
