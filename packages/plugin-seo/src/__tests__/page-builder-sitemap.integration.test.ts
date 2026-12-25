/**
 * Page Builder pages in the site's sitemap, on every configured dialect, with
 * both plugins installed as a site installs them: each published page is
 * listed at its public address in each language it is published in, and a
 * draft is not; the homepage is listed at each language's home root and
 * never at its own address, and the sitemap follows a new homepage; the
 * sitemap follows a publish, an unpublish and a delete; a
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
import {
  defineCollection,
  languageAddressOf,
  publicAddressOf,
  text,
} from "nextly";
import {
  createDynamicHandlers,
  createNextlyProxy,
  createPublicContentRoute,
  type ContentEntry,
} from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { catchUp, lastCatchUp } from "../address-record/catch-up";
import {
  forgetRecord,
  recordedRows,
} from "../address-record/__tests__/record-tables";
import { seoPlugin } from "../plugin";

import { checkedInTurn } from "../problems/check";

import { statementsOf } from "./count-statements";
import { REDIRECTS_SLUG } from "../redirects/collection";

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
  await seedSettled(current);
  return current;
}

/**
 * Wait until the page builder's own start-up seed has made its starter header
 * and footer the site's default header and footer. It runs once the boot
 * hands out the instance, and a page saved while it still writes its starter
 * takes turns with it at the page builder's composition lock: on MySQL a save
 * whose reads are older than the seed's last write is refused as a race, so
 * each case starts once the seed is done.
 *
 * A site that never had header & footer sets starts with its own header and
 * footer: no set is made, so `seededLayout` stays empty, and the seed's last
 * write to the settings names the starter's two components. What follows it
 * is the record that the carry-over is done, a row of the plugin's own
 * options table that takes no composition lock.
 */
async function seedSettled(t: TestNextly): Promise<void> {
  for (let tries = 0; tries < 150; tries++) {
    const settings = (await t.nextly.findSingle({
      slug: "page-builder-settings",
      createIfMissing: false,
      overrideAccess: true,
    } as never)) as {
      defaultHeader?: unknown;
      defaultFooter?: unknown;
    } | null;
    if (settings?.defaultHeader != null && settings?.defaultFooter != null) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("the page builder's start-up seed never settled");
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

/** The pages collection, as core names a type. */
const PAGES = { kind: "collection", slug: "pages" } as const;

/** The page builder's homepage service, as a site's own server code reaches it. */
function homePageOf(t: TestNextly): {
  choose(id: string | null): Promise<unknown>;
} {
  const plugins = (t.nextly as unknown as { plugins: Record<string, unknown> })
    .plugins;
  return (plugins["@nextlyhq/plugin-page-builder"] as Record<string, never>)
    .homePage;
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

/** Every redirect, as `locale|from` → `to`. */
async function redirects(t: TestNextly): Promise<Record<string, string>> {
  const { items } = await t.nextly.find({
    collection: REDIRECTS_SLUG,
    limit: 50,
    overrideAccess: true,
  } as never);
  return Object.fromEntries(
    (items as Record<string, unknown>[]).map(row => [
      `${String(row.locale)}|${String(row.source)}`,
      String(row.target),
    ])
  );
}

/** The site's Proxy, as an app wires it, on the Nextly the test started. */
const proxy = createNextlyProxy({} as Parameters<typeof createNextlyProxy>[0], {
  start: async () => undefined,
  next: () => () => new Response(null),
});

/** Whether the site's Proxy serves `path`, or where it redirects it. */
async function ask(path: string): Promise<string> {
  const response = await proxy(new Request(`${SITE}${path}`));
  const location = response?.headers.get("location");
  return location === null || location === undefined
    ? "served"
    : `${response?.status} ${location}`;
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

    it("lists the homepage at each language's home root, never at its own address, and names the root as its canonical", async () => {
      const t = await boot(dialect, ["en", "de"]);
      const home = await page(t, "Home", "home", "published", "en");
      await t.nextly.update({
        collection: "pages",
        id: home,
        data: {
          title: "Startseite",
          slug: "startseite",
          status: "published",
          _overwrite: true,
        },
        locale: "de",
        overrideAccess: true,
      } as never);
      await page(t, "About", "about", "published", "en");
      // Before it is chosen, it is a page like any other.
      expect(await listed()).toContain(`${SITE}${await served("/home", "en")}`);

      await homePageOf(t).choose(home);

      const locs = await listed();
      expect(locs).toEqual(
        expect.arrayContaining([
          `${SITE}${await served("/", "en")}`,
          `${SITE}${await served("/", "de")}`,
          `${SITE}${await served("/about", "en")}`,
        ])
      );
      expect(await served("/", "de")).toBe("/de");
      expect(locs).not.toContain(`${SITE}${await served("/home", "en")}`);
      expect(locs).not.toContain(`${SITE}${await served("/startseite", "de")}`);
      // Its address everywhere core answers one, and its head's canonical.
      expect(
        await publicAddressOf(PAGES, { id: home, slug: "home" }, "en")
      ).toEqual({ status: "resolved", path: "/" });
      const head = await createPublicContentRoute({
        collections: ["pages"],
        nextly: t.nextly,
        render: (entry: ContentEntry) => String(entry.title),
      }).generateMetadata({ params: { slug: ["home"] } });
      // Read with no language named, as a route outside the language
      // segment reads it: the root itself, not the page's own "/home".
      expect(head.alternates?.canonical).toBe("/");
    });

    it("follows a new homepage, an unpublished one, and no homepage", async () => {
      const t = await boot(dialect);
      const home = await page(t, "Home", "home", "published");
      const about = await page(t, "About", "about", "published");
      const homePage = homePageOf(t);
      await homePage.choose(home);
      expect(await listed()).toEqual(
        expect.arrayContaining([`${SITE}/`, `${SITE}/about`])
      );

      // Another homepage: the root stays listed, held by it; the old one is
      // back at its own address, and the new one's own address leaves.
      await homePage.choose(about);
      let locs = await listed();
      expect(locs).toEqual(
        expect.arrayContaining([`${SITE}/`, `${SITE}/home`])
      );
      expect(locs).not.toContain(`${SITE}/about`);

      // Unpublished, it stays the homepage and leaves the sitemap; published
      // again, it is back at the root.
      const set = (status: string) =>
        t.nextly.update({
          collection: "pages",
          id: about,
          data: { status, _overwrite: true },
          overrideAccess: true,
        } as never);
      await set("draft");
      locs = await listed();
      expect(locs).not.toContain(`${SITE}/`);
      expect(locs).not.toContain(`${SITE}/about`);
      await set("published");
      expect(await listed()).toContain(`${SITE}/`);

      // No homepage: nothing is listed at the root.
      await homePage.choose(null);
      locs = await listed();
      expect(locs).not.toContain(`${SITE}/`);
      expect(locs).toEqual(
        expect.arrayContaining([`${SITE}/home`, `${SITE}/about`])
      );
    });

    it("reads the homepage's root as many times for six pages as for two", async () => {
      const t = await boot(dialect);
      const saved = [
        await page(t, "Home", "home", "published"),
        await page(t, "About", "about", "published"),
      ];
      await homePageOf(t).choose(saved[0] ?? null);
      // Each save's own check, which runs after it, done before a count.
      const checked = () =>
        Promise.all(saved.map(id => checkedInTurn("pages", id)));
      /** The statements reading the page builder's address store, in one read of the sitemap. */
      const rootReads = async () => {
        await checked();
        return (await statementsOf(dialect, () => listed())).filter(sql =>
          /nx_pb_address_claims/i.test(sql)
        ).length;
      };
      const two = await rootReads();
      for (const slug of ["services", "team", "contact", "faq"]) {
        saved.push(await page(t, slug, slug, "published"));
      }
      const six = await rootReads();
      expect(await listed()).toHaveLength(6);
      expect(six).toBe(two);
    });

    it("leaves no redirect from a language's home root when the homepage is cleared", async () => {
      const t = await boot(dialect, ["en", "de"]);
      const home = await page(t, "Home", "home", "published", "en");
      await t.nextly.update({
        collection: "pages",
        id: home,
        data: {
          title: "Startseite",
          slug: "startseite",
          status: "published",
          _overwrite: true,
        },
        locale: "de",
        overrideAccess: true,
      } as never);
      const homePage = homePageOf(t);
      await homePage.choose(home);

      // No homepage: the page is back at its own address, and the root is
      // the site's own again, in each language, never sent to the page.
      await homePage.choose(null);
      const left = await redirects(t);
      expect(
        Object.keys(left).filter(at => at === "en|/" || at === "de|/")
      ).toEqual([]);
      expect(await ask(await served("/", "en"))).toBe("served");
      expect(await ask(await served("/", "de"))).toBe("served");
      expect(await ask(await served("/home", "en"))).toBe("served");
    });
  }
);
