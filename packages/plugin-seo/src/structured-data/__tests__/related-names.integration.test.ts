/**
 * On every configured dialect, with the Page Builder and the SEO plugin both
 * installed: a post its collection's template draws is served the same
 * structured data and article tags Inspect shows for it, naming the author,
 * the tags and the category its relationships hold, as a visitor may read
 * them.
 *
 * The page is asked of the site's one content route
 * (`createPublicContentPage`, with the Page Builder's own provider), which
 * reads the post's relationships as ids. Inspect is asked through core's
 * handler with a real API key.
 */
import { rmdir } from "node:fs/promises";
import path from "node:path";

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createPublicContentPage } from "@nextlyhq/blocks-react/next";
import { pageBuilder, pageBuilderContent } from "@nextlyhq/plugin-page-builder";
import { getCachedNextly, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import {
  defineCollection,
  defineSingle,
  group,
  relationship,
  repeater,
  richText,
  text,
  upload,
} from "nextly/config";
import { createDynamicHandlers, createPublicSingleRoute } from "nextly/runtime";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { seoPlugin } from "../../plugin";
import type { ReceivedAnswer } from "../../received/contract";
import { structuredDataProblems } from "../provider";

// The site is served nowhere: no request of the plugin's leaves this test.
vi.mock("../../received/fetch", async importOriginal => ({
  ...(await importOriginal<typeof import("../../received/fetch")>()),
  fetchAs: async () => ({
    kind: "failed",
    reason: "private",
    message: "Not fetched in this test.",
    redirects: [],
    ms: 0,
  }),
}));

/** The package's own `public` folder, the default local storage. */
const UPLOADS = path.resolve(import.meta.dirname, "../../../public");

let current: TestNextly | undefined;
/** The SEO plugin's own context, as its previews read a page through it. */
let seoContext: PluginContext | undefined;
/** The media items a test added, deleted with every file made for them. */
const uploaded: string[] = [];

afterEach(async () => {
  for (const id of uploaded.splice(0)) {
    await current?.nextly.media.delete({ id });
  }
  await current?.destroy();
  current = undefined;
  // The folders the uploads were put in, where nothing else is left in them.
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  for (const folder of [
    `uploads/${year}/${month}`,
    `uploads/${year}`,
    "uploads",
    "",
  ]) {
    await rmdir(path.join(UPLOADS, folder)).catch(() => undefined);
  }
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const seo = seoPlugin({
    collections: ["posts", "articles", "events"],
    singles: ["story"],
    sitemap: false,
    baseUrl: "https://example.com",
    structuredData: {
      brand: { name: "Acme" },
      types: {
        posts: { type: "blogPosting" },
        articles: { type: "blogPosting" },
        events: { type: "event" },
        "single:story": { type: "blogPosting" },
      },
    },
  });
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    localization: { locales: ["en", "de", "fr"], defaultLocale: "en" },
    languageAddresses: { by: "prefix", defaultLanguage: "unprefixed" },
    // The Public role a visitor is judged by, as a site's boot grants it.
    seedPublic: true,
    plugins: [
      pageBuilder({
        templates: {
          addresses: {
            posts: "/blog",
            articles: "/articles",
            events: "/events",
          },
        },
      }),
      {
        ...seo,
        init(ctx) {
          seoContext = ctx;
          return seo.init?.(ctx);
        },
      },
    ],
    singles: [
      defineSingle({
        slug: "story",
        access: { read: () => true },
        publicAddress: "/story",
        fields: [
          text({ name: "title" }),
          text({ name: "publishedAt" }),
          relationship({ name: "author", relationTo: "authors" }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: "authors",
        status: true,
        localized: true,
        access: { read: () => true },
        fields: [text({ name: "name", localized: true })],
      }),
      // Authors only staff may read: no visitor is let in.
      defineCollection({
        slug: "staff",
        access: { read: ({ user }) => user !== undefined && user !== null },
        fields: [text({ name: "name" })],
      }),
      // Authors anyone may read, but not by name.
      defineCollection({
        slug: "contributors",
        access: { read: () => true },
        fields: [
          text({
            name: "name",
            access: { read: ({ req }) => Boolean(req.user) },
          }),
        ],
        publicAddress: "/contributors/{slug}",
      }),
      // Authors named to anyone, their role (`title`) not.
      defineCollection({
        slug: "editors",
        access: { read: () => true },
        fields: [
          text({ name: "name" }),
          text({
            name: "title",
            access: { read: ({ req }) => Boolean(req.user) },
          }),
        ],
      }),
      // As contributors, their name held in another field.
      defineCollection({
        slug: "columnists",
        access: { read: () => true },
        fields: [
          text({
            name: "fullName",
            access: { read: ({ req }) => Boolean(req.user) },
          }),
        ],
        publicAddress: "/columnists/{slug}",
      }),
      defineCollection({
        slug: "topics",
        status: true,
        access: { read: () => true },
        fields: [text({ name: "name" })],
      }),
      // People named by a `title` shown as "Name", with more about them than
      // a page needs to name them.
      defineCollection({
        slug: "people",
        status: true,
        versions: { drafts: true },
        access: { read: () => true },
        fields: [
          text({ name: "title", label: "Name" }),
          text({ name: "slug" }),
          text({ name: "jobTitle" }),
          richText({ name: "bio" }),
          upload({ name: "photo", relationTo: "media" }),
          repeater({ name: "profiles", fields: [text({ name: "url" })] }),
        ],
      }),
      defineCollection({
        slug: "articles",
        status: true,
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          text({ name: "slug", unique: true }),
          text({ name: "publishedAt" }),
          upload({ name: "cover", relationTo: "media" }),
          relationship({ name: "author", relationTo: "people" }),
          relationship({ name: "reviewer", relationTo: "people" }),
        ],
        publicAddress: "/articles/{slug}",
      }),
      defineCollection({
        slug: "venues",
        access: { read: () => true },
        fields: [
          text({ name: "name" }),
          group({
            name: "address",
            fields: [text({ name: "street" }), text({ name: "city" })],
          }),
        ],
      }),
      defineCollection({
        slug: "events",
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          text({ name: "slug", unique: true }),
          text({ name: "startDate" }),
          relationship({ name: "venue", relationTo: "venues" }),
        ],
        publicAddress: "/events/{slug}",
      }),
      defineCollection({
        slug: "posts",
        status: true,
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          text({ name: "slug", unique: true }),
          text({ name: "publishedAt" }),
          upload({ name: "cover", relationTo: "media" }),
          relationship({
            name: "author",
            relationTo: [
              "authors",
              "staff",
              "contributors",
              "columnists",
              "editors",
            ],
          }),
          relationship({ name: "tags", relationTo: "topics", hasMany: true }),
          relationship({ name: "category", relationTo: "topics" }),
        ],
        publicAddress: "/blog/{slug}",
      }),
    ],
  });
  for (const collection of ["posts", "articles", "events"]) {
    await create(current, "templates", {
      title: collection,
      collection,
      content: { formatVersion: 1, kind: "template", nodes: [], settings: {} },
      status: "published",
    });
  }
  return current;
}

/** Creates an entry and answers its id. */
async function create(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const { item } = await t.nextly.create({
    collection,
    data,
    overrideAccess: true,
  });
  return String(item.id);
}

/** A share-sized picture in the media library. */
async function picture(t: TestNextly): Promise<string> {
  const data = await sharp({
    create: { width: 1200, height: 630, channels: 3, background: "#0f3d2a" },
  })
    .png()
    .toBuffer();
  const image = await t.nextly.media.upload({
    file: { data, name: "cover.png", mimetype: "image/png", size: data.length },
    altText: "Cover",
  });
  uploaded.push(image.id);
  return image.id;
}

/** The page at `path` as its route serves it: its head and its graph. */
async function served(t: TestNextly, path: string, locale?: string) {
  const route = createPublicContentPage({
    ...pageBuilderContent({ nextly: t.nextly as never }),
    pages: {
      collections: ["pages"],
      field: "content",
      nextly: t.nextly as never,
      ...(locale === undefined ? {} : { locale }),
    },
  });
  const params = { slug: path.split("/") };
  const head = await route.generateMetadata({ params });
  const element: ReactElement = await route.ContentPage({ params });
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  const html = await new Response(stream).text();
  const script =
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  const graph = (
    JSON.parse(script ?? "{}") as { "@graph"?: Record<string, unknown>[] }
  )["@graph"];
  return {
    openGraph: head.openGraph as Record<string, unknown> | undefined,
    html,
    types: (graph ?? []).map(node => node["@type"]),
    post: graph?.find(node => node["@type"] === "BlogPosting"),
  };
}

/** An API key that may run Inspect and read every collection here. */
async function inspectorKey(t: TestNextly): Promise<string> {
  const direct = t.nextly as unknown as {
    users: {
      create(args: { data: unknown }): Promise<{ item: { id: string } }>;
    };
    permissions: {
      find(args: {
        limit: number;
      }): Promise<{ items: { id: string; slug: string }[] }>;
    };
    roles: {
      create(args: { data: unknown }): Promise<{ item: { id: string } }>;
    };
  };
  const owner = await direct.users.create({
    data: {
      email: "editor@example.com",
      password: "Password123!",
      name: "Editor",
      isActive: true,
    },
  });
  const seeded = await direct.permissions.find({ limit: 500 });
  const permissionIds = [
    "read-posts",
    "read-authors",
    "read-staff",
    "read-contributors",
    "read-columnists",
    "read-topics",
    "read-media",
    "check-seo",
  ].map(slug => {
    const found = seeded.items.find(item => item.slug === slug);
    if (found === undefined) throw new Error(`${slug} is not seeded`);
    return found.id;
  });
  const role = await direct.roles.create({
    data: { name: "Inspector", slug: "inspector", permissionIds },
  });
  const keys = t.getService("apiKeyService") as unknown as {
    createApiKey(userId: string, input: unknown): Promise<{ key: string }>;
  };
  const { key } = await keys.createApiKey(owner.item.id, {
    name: "inspector",
    tokenType: "role-based",
    roleId: role.item.id,
    expiresIn: "unlimited",
  });
  return key;
}

/** What Inspect says Nextly holds for the post, as someone who may check it. */
async function inspected(t: TestNextly, path: string) {
  const segments = ["plugins", "@nextlyhq", "plugin-seo", "received"];
  const response = await createDynamicHandlers().POST(
    new Request(`https://admin.example/api/${segments.join("/")}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await inspectorKey(t)}`,
        "content-type": "application/json",
      },
      // Another port of the site's host: answered with what Nextly holds,
      // and never fetched.
      body: JSON.stringify({
        address: `https://example.com:8443/${path}`,
      }),
    }),
    { params: Promise.resolve({ params: segments }) }
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const { structuredData } = (await response.json()) as ReceivedAnswer;
  return {
    types: structuredData?.items.map(item => item.type),
    leftOut: structuredData?.leftOut,
    json: structuredData?.json ?? "",
  };
}

describe.each(getConfiguredTestDialects())(
  "the related entries a templated post names (%s)",
  dialect => {
    it("serves the post with its author, tags and category, and its article tags", async () => {
      const t = await boot(dialect);
      const author = await create(t, "authors", {
        name: "Sara Khan",
        status: "published",
      });
      const guides = await create(t, "topics", {
        name: "Guides",
        status: "published",
      });
      const release = await create(t, "topics", {
        name: "Releases",
        status: "published",
      });
      const secret = await create(t, "topics", {
        name: "Secret topic",
        status: "draft",
      });
      await create(t, "posts", {
        title: "Ship fast",
        slug: "ship-fast",
        publishedAt: "2026-11-10",
        cover: await picture(t),
        author: { relationTo: "authors", value: author },
        tags: [guides, secret, release],
        category: guides,
        status: "published",
      });

      const page = await served(t, "blog/ship-fast");
      const inspect = await inspected(t, "blog/ship-fast");

      // What Inspect shows is what the page is served.
      expect(inspect.types).toContain("BlogPosting");
      expect(page.types).toEqual(inspect.types);
      expect(page.post).toMatchObject({
        author: { "@type": "Person", name: "Sara Khan" },
        keywords: "Guides, Releases",
        articleSection: "Guides",
      });
      expect(page.openGraph).toMatchObject({
        type: "article",
        authors: ["Sara Khan"],
        tags: ["Guides", "Releases"],
      });
      expect(page.html + inspect.json).not.toContain("Secret topic");
    });

    it.each([
      ["a draft", "authors", { name: "Hidden Writer", status: "draft" }],
      ["one no visitor may read", "staff", { name: "Hidden Writer" }],
      [
        "one whose name visitors may not read",
        "contributors",
        { name: "Hidden Writer", slug: "kept-back" },
      ],
      [
        "one whose full name visitors may not read",
        "columnists",
        { fullName: "Hidden Writer", slug: "kept-back" },
      ],
    ])(
      "names no author who is %s, and Inspect says the same",
      async (_, collection, data) => {
        const t = await boot(dialect);
        const author = await create(t, collection, data);
        await create(t, "posts", {
          title: "Unsigned",
          slug: "unsigned",
          publishedAt: "2026-11-10",
          cover: await picture(t),
          author: { relationTo: collection, value: author },
          status: "published",
        });

        const page = await served(t, "blog/unsigned");
        expect(page.types).toContain("WebPage");
        expect(page.types).not.toContain("BlogPosting");
        const { authors, ...card } = page.openGraph ?? {};
        expect(authors).toBeUndefined();

        const inspect = await inspected(t, "blog/unsigned");
        expect(inspect.types).toEqual(page.types);
        for (const kept of ["Hidden Writer", "kept-back", author]) {
          expect(page.html + JSON.stringify(card)).not.toContain(kept);
          expect(inspect.json).not.toContain(kept);
        }
        expect(inspect.leftOut).toEqual([
          expect.objectContaining({ type: "BlogPosting" }),
        ]);
      }
    );

    it("names an author whose name visitors may read, whatever else of them they may not", async () => {
      const t = await boot(dialect);
      const author = await create(t, "editors", {
        name: "Sara Khan",
        title: "Hidden Role",
      });
      await create(t, "posts", {
        title: "Signed",
        slug: "signed",
        publishedAt: "2026-11-10",
        cover: await picture(t),
        author: { relationTo: "editors", value: author },
        status: "published",
      });

      const page = await served(t, "blog/signed");
      expect(page.post?.author).toMatchObject({ name: "Sara Khan" });
      expect(page.openGraph?.authors).toEqual(["Sara Khan"]);
      expect(page.html).not.toContain("Hidden Role");
    });

    it("names an author by their `title`, and neither reads nor waits for a reviewer", async () => {
      const t = await boot(dialect);
      const author = await create(t, "people", {
        title: "Sara Khan",
        slug: "sara",
        status: "published",
      });
      const reviewer = await create(t, "people", {
        title: "Hidden Reviewer",
        slug: "omar",
        status: "draft",
      });
      await create(t, "articles", {
        title: "Ship fast",
        slug: "ship-fast",
        publishedAt: "2026-11-10",
        cover: await picture(t),
        author,
        reviewer,
        status: "published",
      });
      await create(t, "articles", {
        title: "Unsigned",
        slug: "unsigned",
        publishedAt: "2026-11-10",
        cover: await picture(t),
        reviewer,
        status: "published",
      });
      const find = vi.spyOn(await getCachedNextly(), "find");

      const unsigned = await served(t, "articles/unsigned");
      expect(unsigned.types).toContain("WebPage");
      expect(unsigned.types).not.toContain("BlogPosting");
      expect(
        find.mock.calls.some(([args]) => args.collection === "people")
      ).toBe(false);

      const page = await served(t, "articles/ship-fast");

      expect(page.post?.author).toEqual({
        "@type": "Person",
        name: "Sara Khan",
      });
      const reads = find.mock.calls.filter(
        ([args]) => args.collection === "people"
      );
      expect(reads.length).toBeGreaterThan(0);
      expect(JSON.stringify(reads)).toContain(author);
      expect(JSON.stringify(reads)).not.toContain(reviewer);
    });

    it("names an author in the page's language, and nobody where they are not published in it", async () => {
      const t = await boot(dialect);
      const author = await create(t, "authors", {
        name: "Sara (en)",
        status: "published",
      });
      await t.nextly.update({
        collection: "authors",
        id: author,
        locale: "de",
        data: { name: "Sara (de)", status: "published", _overwrite: true },
        overrideAccess: true,
      });
      const post = {
        title: "Ship fast",
        slug: "ship-fast",
        publishedAt: "2026-11-10",
        cover: await picture(t),
        author: { relationTo: "authors", value: author },
        status: "published",
      };
      const id = await create(t, "posts", post);
      for (const locale of ["de", "fr"]) {
        await t.nextly.update({
          collection: "posts",
          id,
          locale,
          data: { ...post, _overwrite: true },
          overrideAccess: true,
        });
      }

      const authorIn = async (locale: string) =>
        (await served(t, "blog/ship-fast", locale)).post?.author;
      expect(await authorIn("en")).toMatchObject({ name: "Sara (en)" });
      expect(await authorIn("de")).toMatchObject({ name: "Sara (de)" });
      // Neither the default language nor the one asked before stands in.
      expect(await authorIn("fr")).toBeUndefined();
    });

    it("names a Single's author, and an event's venue with its address", async () => {
      const t = await boot(dialect);
      const author = await create(t, "authors", {
        name: "Sara Khan",
        status: "published",
      });
      await t.nextly.updateSingle({
        slug: "story",
        data: {
          title: "Our story",
          publishedAt: "2026-11-10",
          author,
          _overwrite: true,
        },
        overrideAccess: true,
      });
      const story = await createPublicSingleRoute({
        slug: "story",
        nextly: t.nextly,
        render: (_, context) => context.structuredData,
        buildMetadata: () => ({ openGraph: { images: ["/cover.jpg"] } }),
      }).SinglePage();
      expect(story).toContain('"BlogPosting"');
      expect(story).toContain("Sara Khan");

      const venue = await create(t, "venues", {
        name: "Expo Centre",
        address: { street: "1 Main Road", city: "Lahore" },
      });
      await create(t, "events", {
        title: "Meetup",
        slug: "meetup",
        startDate: "2026-12-30",
        venue,
      });
      const { html } = await served(t, "events/meetup");
      expect(html).toContain('"Event"');
      expect(html).toContain("1 Main Road");
    });

    it("tells a page with no author from one whose author visitors can't read, whoever previews it", async () => {
      const t = await boot(dialect);
      const staff = await create(t, "staff", { name: "Hidden Writer" });
      const post = {
        title: "Unsigned",
        publishedAt: "2026-11-10",
        cover: await picture(t),
        status: "published",
      };
      // As a preview read by someone who may read staff holds it.
      const problemsOf = async (author: unknown) =>
        (
          await structuredDataProblems(
            seoContext!,
            {
              source: {
                kind: "entry",
                collection: "posts",
                entry: { ...post, id: "p1", slug: "unsigned", author },
              },
              code: {},
              derived: {},
            },
            {
              readStructuredDataRules: async () => ({
                origin: "https://example.com",
                brand: { name: "Acme" },
                types: { posts: { type: "blogPosting" } },
              }),
            }
          )
        ).map(({ detail, fix }) => [detail, fix]);
      expect(await problemsOf(null)).toEqual([["author", "content"]]);
      expect(
        await problemsOf({
          relationTo: "staff",
          value: { id: staff, name: "Hidden Writer" },
        })
      ).toEqual([["author", "access"]]);
    });
  }
);
