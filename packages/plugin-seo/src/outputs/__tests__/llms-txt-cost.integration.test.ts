/**
 * On every configured dialect: the sitemap, llms.txt and llms-full.txt read
 * what they read for the pages they list a type at a time and a run of
 * Singles at a time, never a page at a time, so more pages cost no more
 * reads, and a Single more costs only the reads of its own document. Reads
 * that wait on nothing else are sent at once, and the files say exactly
 * what they said when each was read in turn.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { SanitizedNextlyConfig } from "nextly";
import {
  defineCollection,
  defineSingle,
  relationship,
  richText,
  text,
  textarea,
  upload,
} from "nextly";
import { createDynamicHandlers, createNextlyProxy } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { eq } from "@nextlyhq/plugin-sdk/db";

import { lastCatchUp } from "../../address-record/catch-up";
import { claimKey } from "../../address-record/rows";
import {
  holdNextStatement,
  statementsOf,
  statementsSoFar,
} from "../../__tests__/count-statements";
import { seoPlugin } from "../../plugin";
import { checkedInTurn } from "../../problems/check";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";
import { addressClaims } from "../../schema/tables";
import { readSeoRules } from "../../settings/rules";
import { listPages } from "../listing";

const SITE = "https://acme.example";

const FILES = ["sitemap.xml", "llms.txt", "llms-full.txt"] as const;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

let current: TestNextly | undefined;

/** The SEO plugin's own context in the current test, from its start. */
let seoContext: PluginContext | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  seoContext = undefined;
});

const open = { read: () => true };

/** The collections each published batch adds a page to. */
const LISTED = ["categories", "tags", "members"] as const;

/** A listing collection: a title, an address, and words. */
const listingCollection = (slug: string, address: string, readable = true) =>
  defineCollection({
    slug,
    status: true,
    access: readable ? open : { read: () => false },
    fields: [
      text({ name: "title" }),
      text({ name: "slug" }),
      textarea({ name: "excerpt" }),
    ],
    publicAddress: address,
  });

/**
 * A site with SEO on a blog's collections, one the public may not read,
 * the home page and `singles` more Singles, each its own type.
 */
async function boot(dialect: TestDialect, singles: number) {
  const extra = Array.from({ length: singles }, (_, at) => `s${at}`);
  const plugin = seoPlugin({
    collections: ["posts", ...LISTED],
    singles: ["home", ...extra],
    baseUrl: SITE,
  });
  current = await createTestNextly({
    dialect,
    // The Public role a real boot makes, which judges every visitor's read.
    seedPublic: true,
    plugins: [
      {
        ...plugin,
        init(ctx) {
          seoContext = ctx;
          return plugin.init?.(ctx);
        },
      },
    ],
    collections: [
      listingCollection("categories", "/blog/category/{slug}"),
      listingCollection("tags", "/blog/tag/{slug}"),
      // Pages the public may not read, listed by their address alone.
      listingCollection("members", "/members/{slug}", false),
      defineCollection({
        slug: "posts",
        status: true,
        access: open,
        fields: [
          text({ name: "title" }),
          text({ name: "slug" }),
          textarea({ name: "excerpt" }),
          upload({ name: "featuredImage", relationTo: "media" }),
          relationship({ name: "category", relationTo: "categories" }),
          relationship({ name: "tags", relationTo: "tags", hasMany: true }),
          richText({ name: "body" }),
        ],
        publicAddress: "/blog/{slug}",
      }),
    ],
    singles: ["home", ...extra].map(slug =>
      defineSingle({
        slug,
        access: open,
        fields: [text({ name: "title" }), richText({ name: "intro" })],
        publicAddress: slug === "home" ? "/" : `/${slug}`,
      })
    ),
  });
  const t = current;
  const saved: [string, string][] = [];
  for (const slug of ["home", ...extra]) {
    const single = await t.nextly.updateSingle({
      slug,
      data: { _overwrite: true, title: `The ${slug} page` },
    });
    saved.push([`single:${slug}`, String((single as { id: unknown }).id)]);
  }
  await t.nextly.updateSingle({
    slug: SEO_SETTINGS_SLUG,
    data: {
      _overwrite: true,
      siteName: "Acme",
      llmsTxt: true,
      llmsFullTxt: true,
      plainTextCopies: true,
    },
  });
  await settled(saved);
  return t;
}

/** Once every save's own check and the record's catch-up are done. */
async function settled(saved: readonly [string, string][]): Promise<void> {
  await Promise.all(saved.map(([type, id]) => checkedInTurn(type, id)));
  await lastCatchUp();
}

const words = (value: string) => ({ type: "text", text: value, format: 0 });

/**
 * Publish pages `from` to `to` - 1: a category, a tag and a member each,
 * and a post with a picture, its category and its tag.
 */
async function publish(t: TestNextly, from: number, to: number) {
  const saved: [string, string][] = [];
  for (let at = from; at < to; at++) {
    const made: Record<string, string> = {};
    for (const collection of LISTED) {
      const created = await t.nextly.create({
        collection,
        data: {
          title: `${collection} ${at}`,
          slug: `c${at}`,
          excerpt: `About ${collection} ${at}.`,
          status: "published",
        },
      });
      made[collection] = String(created.item.id);
      saved.push([collection, made[collection]]);
    }
    const image = await t.nextly.media.upload({
      file: {
        data: PNG,
        name: `p${at}.png`,
        mimetype: "image/png",
        size: PNG.length,
      },
    });
    const post = await t.nextly.create({
      collection: "posts",
      data: {
        title: `Post ${at}`,
        slug: `p${at}`,
        excerpt: `About post ${at}.`,
        featuredImage: String(image.id),
        category: made.categories,
        tags: [made.tags],
        body: {
          root: {
            type: "root",
            children: [{ type: "paragraph", children: [words(`Words ${at}`)] }],
          },
        },
        status: "published",
      },
    });
    saved.push(["posts", String(post.item.id)]);
  }
  await settled(saved);
}

/** A root file, as the site's rewrite reaches the API handler with it. */
async function rootFile(file: string): Promise<string> {
  const response = await createDynamicHandlers().GET(
    new Request(`${SITE}/admin/api/${file}`),
    { params: Promise.resolve({ params: [file] }) }
  );
  expect(response.status).toBe(200);
  return response.text();
}

/**
 * Whether a statement reads one of core's own bookkeeping tables (`nextly_`:
 * whether its access rules, its languages and its caches are still
 * current), read whenever the time it keeps them for runs out, so on no
 * page's account: left out of a count of what the files read.
 */
const bookkeeping = (sql: string): boolean => /\bfrom ["`]nextly_/i.test(sql);

/** How many statements each file's answer sends, asked once before to warm. */
async function readsOfEach(
  dialect: TestDialect,
  site: { singles: number; pages: number }
) {
  const listed = addressesOf(site);
  const counts: Record<string, number> = {};
  for (const file of FILES) {
    await rootFile(file);
    let body = "";
    const sent = await statementsOf(dialect, async () => {
      body = await rootFile(file);
    });
    // Fewer reads count for nothing where a page went unlisted: the file
    // counted names every page of the site, each by its whole address.
    expect([...pagesNamedIn(file, body)].sort(), file).toEqual(
      [...listed].sort()
    );
    counts[file] = sent.filter(sql => !bookkeeping(sql)).length;
  }
  return counts;
}

/**
 * The address of every page `file` names, whole: the sitemap's `<loc>`s,
 * llms.txt's links, a copy's address read as its page's (`/index.md` is
 * the home page's), and llms-full.txt's `Source:` lines.
 */
function pagesNamedIn(file: (typeof FILES)[number], body: string): string[] {
  if (file === "sitemap.xml") {
    return [...body.matchAll(/<loc>([^<]*)<\/loc>/g)].map(m => m[1] ?? "");
  }
  if (file === "llms.txt") {
    return [...body.matchAll(/^- \[[^\]]*\]\(([^)\s]*)\)/gm)].map(m =>
      (m[1] ?? "").replace(/\.md$/, "").replace(/\/index$/, "/")
    );
  }
  return [...body.matchAll(/^Source: (\S+)$/gm)].map(m => m[1] ?? "");
}

/**
 * The address of every page a site from `boot` and `publish` lists: each
 * Single's, and each published page's of every collection.
 */
function addressesOf(site: { singles: number; pages: number }): string[] {
  const singles = Array.from({ length: site.singles }, (_, at) => `/s${at}`);
  const pages = Array.from({ length: site.pages }, (_, at) => [
    `/blog/category/c${at}`,
    `/blog/tag/c${at}`,
    `/members/c${at}`,
    `/blog/p${at}`,
  ]).flat();
  return ["/", ...singles, ...pages].map(path => `${SITE}${path}`);
}

/**
 * Wait until a statement `match` accepts has been sent in the count under
 * way, for at most `ms`: whether it was.
 */
async function sentWithin(match: RegExp, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (statementsSoFar().some(sql => match.test(sql))) return true;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return statementsSoFar().some(sql => match.test(sql));
}

/** The site's Proxy, as an app wires it, on the Nextly the test started. */
const proxy = createNextlyProxy({} as SanitizedNextlyConfig, {
  start: async () => undefined,
  next: () => () => new Response("the page", { status: 200 }),
});

/** A page's plain-text copy, as the site's Proxy answers it. */
async function copyAt(path: string): Promise<string> {
  const response = await proxy(new Request(`${SITE}${path}`));
  expect(response?.status).toBe(200);
  return (await response?.text()) ?? "";
}

/** The statements of `statements` that read the SEO settings. */
const settingsReads = (statements: readonly string[]) =>
  statements.filter(sql => /\bfrom ["`]single_seo_settings["`]/i.test(sql));

/**
 * A site in English and German with two Singles and a collection, each
 * page published in both languages: whatever the plugin's context is, it
 * is kept in `seoContext`.
 */
async function bootInTwoLanguages(dialect: TestDialect) {
  const plugin = seoPlugin({
    collections: ["categories"],
    singles: ["s0", "s1"],
    baseUrl: SITE,
  });
  current = await createTestNextly({
    dialect,
    seedPublic: true,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    plugins: [
      {
        ...plugin,
        init(ctx) {
          seoContext = ctx;
          return plugin.init?.(ctx);
        },
      },
    ],
    collections: [
      defineCollection({
        slug: "categories",
        localized: true,
        status: true,
        access: open,
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "slug", localized: true }),
        ],
        publicAddress: "/blog/category/{slug}",
      }),
    ],
    singles: ["s0", "s1"].map(slug =>
      defineSingle({
        slug,
        localized: true,
        access: open,
        fields: [text({ name: "title", localized: true })],
        publicAddress: `/${slug}`,
      })
    ),
  });
  const t = current;
  const saved: [string, string][] = [];
  for (const slug of ["s0", "s1"]) {
    for (const locale of ["en", "de"]) {
      const single = await t.nextly.updateSingle({
        slug,
        locale,
        data: { _overwrite: true, title: `${slug} ${locale}` },
      });
      saved.push([`single:${slug}`, String((single as { id: unknown }).id)]);
    }
  }
  const categories: string[] = [];
  for (const at of [0, 1]) {
    const created = await t.nextly.create({
      collection: "categories",
      locale: "en",
      data: { title: `c${at} en`, slug: `c${at}`, status: "published" },
    });
    const id = String(created.item.id);
    await t.nextly.update({
      collection: "categories",
      id,
      locale: "de",
      data: {
        title: `c${at} de`,
        slug: `k${at}`,
        status: "published",
        _overwrite: true,
      },
    });
    categories.push(id);
    saved.push(["categories", id]);
  }
  await settled(saved);
  return { t, categories };
}

/**
 * Move every address the record keeps for `holder`, in every language, to
 * a path of its own beside it: the page no longer holds the address it is
 * listed at, so each of its versions is left out as a problem.
 */
async function moveRecordedAddresses(
  ctx: PluginContext,
  holder: { collection: string; id: string }
): Promise<void> {
  const columns = ctx.db.table(addressClaims);
  const rows = (await ctx.db
    .select(addressClaims)
    .where(eq(columns.holderId, holder.id))
    .all()) as unknown as Record<string, unknown>[];
  for (const row of rows) {
    if (row.holderCollection !== holder.collection) continue;
    const moved = `${String(row.path)}-moved`;
    await ctx.db.delete(addressClaims).where(eq(columns.id, row.id));
    await ctx.db.insert(addressClaims, {
      claimKey: claimKey("address", String(row.locale), moved),
      kind: "address",
      locale: String(row.locale),
      path: moved,
      holderCollection: holder.collection,
      holderId: holder.id,
    });
  }
}

describe.each(getConfiguredTestDialects())(
  "the reads of the sitemap and the llms files (%s)",
  dialect => {
    it("reads more pages of a type in no more statements, and a Single more in its own documents' reads alone", async () => {
      const t = await boot(dialect, 2);
      await publish(t, 0, 3);
      const fewer = await readsOfEach(dialect, { singles: 2, pages: 3 });
      // Three times the pages of every collection: not one read more.
      await publish(t, 3, 9);
      expect(await readsOfEach(dialect, { singles: 2, pages: 9 })).toEqual(
        fewer
      );

      // Four Singles more, each a type of its own. The sitemap reads each
      // Single's document once; the llms files once more, as the public
      // reads it. Who holds its address, the languages it is published in
      // and when its content changed are read once for every Single.
      await current?.destroy();
      await publish(await boot(dialect, 6), 0, 3);
      const more = await readsOfEach(dialect, { singles: 6, pages: 3 });
      const added = 4;
      expect(more["sitemap.xml"]).toBeLessThanOrEqual(
        (fewer["sitemap.xml"] ?? 0) + added
      );
      for (const file of ["llms.txt", "llms-full.txt"]) {
        expect(more[file]).toBeLessThanOrEqual((fewer[file] ?? 0) + 2 * added);
      }
    }, 240_000);

    // A synchronous driver answers each statement before the next is sent,
    // so only a dialect whose statements can be held shows it.
    it.skipIf(dialect === "sqlite")(
      "reads each Single's document, and each type's pages, without waiting on another's",
      async () => {
        const t = await boot(dialect, 3);
        await publish(t, 0, 2);
        for (const [held, other] of [
          [/from ["`]single_s0["`]/, /from ["`]single_s1["`]/],
          [/from ["`]dc_categories["`]/, /from ["`]dc_tags["`]/],
        ] as const) {
          await rootFile("sitemap.xml");
          const hold = holdNextStatement(dialect, held);
          let sent = false;
          await statementsOf(dialect, async () => {
            const answer = rootFile("sitemap.xml");
            try {
              await hold.reached;
              // Sent while the first waits: the two are read at once.
              sent = await sentWithin(other, 5000);
            } finally {
              hold.release();
            }
            await answer;
          });
          expect(sent).toBe(true);
        }
      },
      120_000
    );

    it("lists the pages and problems a part at a time would, in its order", async () => {
      const t = await boot(dialect, 3);
      await publish(t, 0, 3);
      const ctx = seoContext;
      if (ctx === undefined) throw new Error("the SEO plugin never started");
      const options = { origin: SITE, readRules: readSeoRules };
      const atOnce = await listPages(ctx, options);
      // With a limit no site reaches, read a part at a time, in turn.
      const inTurn = await listPages(ctx, {
        ...options,
        limit: Number.MAX_SAFE_INTEGER,
      });
      expect(atOnce).toEqual(inTurn);
      expect(atOnce.pages.map(page => page.path)).toEqual(
        expect.arrayContaining(["/", "/s0", "/s1", "/s2", "/blog/p1"])
      );
      // llms.txt lists them in the listing's order, the Singles together.
      const llms = await rootFile("llms.txt");
      const pages = llms.slice(llms.indexOf("## Pages\n"));
      expect(pages.match(/^- .*$/gm)).toEqual(
        atOnce.pages
          .filter(page => page.holder.collection.startsWith("single:"))
          .map(page => {
            const slug = page.holder.collection.slice("single:".length);
            // The home page's own name is its title, the site's name and all.
            const name =
              slug === "home" ? "The home page | Acme" : `The ${slug} page`;
            const copy = page.path === "/" ? "/index" : page.path;
            return `- [${name}](${SITE}${copy}.md)`;
          })
      );
    }, 120_000);

    it("answers a page's copy with the settings read once a language, whatever the site holds", async () => {
      const counts: number[] = [];
      for (const [singles, pages] of [
        [2, 3],
        [6, 9],
      ] as const) {
        await current?.destroy();
        await publish(await boot(dialect, singles), 0, pages);
        for (const path of ["/blog/p0.md", "/s0.md", "/index.md"]) {
          await copyAt(path);
          const sent = await statementsOf(dialect, () => copyAt(path));
          // Once with no language named, once in the page's own.
          expect(settingsReads(sent).length).toBeLessThanOrEqual(2);
          counts.push(sent.filter(sql => !bookkeeping(sql)).length);
        }
      }
      // A copy reads its own page alone: a bigger site costs it nothing.
      expect(counts.slice(3)).toEqual(counts.slice(0, 3));
    }, 240_000);

    it("keeps every Single's problems and a type's, in each language, in the order read in turn", async () => {
      const { categories } = await bootInTwoLanguages(dialect);
      const ctx = seoContext;
      if (ctx === undefined) throw new Error("the SEO plugin never started");
      const singleIds = new Map<string, string>();
      for (const row of (await ctx.db
        .select(addressClaims)
        .all()) as unknown as Record<string, unknown>[]) {
        const collection = String(row.holderCollection);
        if (collection.startsWith("single:")) {
          singleIds.set(collection, String(row.holderId));
        }
      }
      const moved = [
        { collection: "categories", id: categories[0] ?? "" },
        { collection: "single:s0", id: singleIds.get("single:s0") ?? "" },
        { collection: "single:s1", id: singleIds.get("single:s1") ?? "" },
      ];
      for (const holder of moved) await moveRecordedAddresses(ctx, holder);
      const options = { origin: SITE, readRules: readSeoRules };
      const inTurn = await listPages(ctx, {
        ...options,
        limit: Number.MAX_SAFE_INTEGER,
      });
      // Each moved page's versions, a type at a time, each type's in the
      // order its languages are read: the default first.
      expect(
        inTurn.problems.map(problem => [
          problem.kind,
          problem.holder.collection,
          problem.language,
        ])
      ).toEqual([
        ["not-recorded", "categories", "en"],
        ["not-recorded", "categories", "de"],
        ["not-recorded", "single:s0", "en"],
        ["not-recorded", "single:s0", "de"],
        ["not-recorded", "single:s1", "en"],
        ["not-recorded", "single:s1", "de"],
      ]);
      // Read at once, the Singles together: the same pages and problems.
      expect(await listPages(ctx, options)).toEqual(inTurn);
    }, 120_000);
  }
);
