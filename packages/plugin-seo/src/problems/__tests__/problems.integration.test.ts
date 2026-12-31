/**
 * On every configured dialect: a saved page is checked and what was found is
 * kept, a fix clears its problem when the page is saved again, a deletion
 * forgets the page, a change marks the full check out of date, a full check
 * reads every public page, and serving a page checks nothing.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import {
  defineCollection,
  defineSingle,
  getService,
  richText,
  text,
} from "nextly";
import { createPublicContentRoute, type ContentEntry } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { seoPlugin } from "../../plugin";
import { lastCatchUp } from "../../address-record/catch-up";
import { recordProxySeen } from "../../redirects/proxy-seen";
import { putRedirect } from "../../redirects/store";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";
import { readSeoRules } from "../../settings/rules";
import { structuredDataFromSettings } from "../../settings/structured-data-rules";
import { noSocialCardRules } from "../../social/card";
import { rulesFromOptions } from "../../structured-data/rules";
import {
  checkSite,
  pageRefKey,
  problemList,
  type ProblemChecks,
  type Reader,
} from "../check";
import type { Problem } from "../contract";
import { linkedPageKey } from "../link-graph";
import { PROBLEMS_SLUG, savePage } from "../store";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** The SEO plugin's context the current test runs with. */
let seoContext: PluginContext | undefined;

/**
 * A reader who may read only the pages `allowed` names, of the types
 * `types` names, counting entries as the system does.
 */
function only(
  allowed: (page: { type: string; id: string }) => boolean,
  types: (type: string) => boolean = () => true
): Reader {
  return {
    pages: async pages => new Set(pages.filter(allowed).map(pageRefKey)),
    readsType: types,
    seesRedirects: true,
    count: async type => {
      if (!seoContext) throw new Error("no SEO plugin context");
      return seoContext.services.collections.count(type, {}, { as: "system" });
    },
  };
}

/** A reader who may read every page. */
const everything: Reader = only(() => true);

/** The checks as the plugin runs them for `posts`, with nothing set. */
const CHECKS: ProblemChecks = {
  targets: ["posts", "notes"],
  singles: [],
  readers: {
    readRules: readSeoRules,
    readStructuredDataRules: structuredDataFromSettings(
      rulesFromOptions(undefined, undefined)
    ),
    readSocialCardRules: noSocialCardRules,
  },
};

/**
 * The SEO plugin, handing over the context it starts with: its own, which
 * alone may read the rows its checks keep.
 */
function seoWithContext(
  seen: { ctx?: PluginContext },
  collections: string[] = ["posts", "notes"]
): PluginDefinition {
  const plugin = seoPlugin({ collections });
  return {
    ...plugin,
    init(ctx) {
      seen.ctx = ctx;
      return plugin.init?.(ctx);
    },
  };
}

async function boot(dialect: TestDialect) {
  const seen: { ctx?: PluginContext } = {};
  current = await createTestNextly({
    dialect,
    plugins: [seoWithContext(seen)],
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          text({ name: "slug" }),
          text({ name: "excerpt" }),
          richText({ name: "body" }),
        ],
        publicAddress: "/blog/{slug}",
      }),
      // SEO is added to it, but it has no address of its own.
      defineCollection({
        slug: "notes",
        labels: { singular: "Note", plural: "Notes" },
        access: { read: () => true },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  if (!seen.ctx) throw new Error("the SEO plugin never started");
  seoContext = seen.ctx;
  return { t: current, ctx: seen.ctx };
}

/** Rich text holding one paragraph with a link to `href`, and one image. */
function body(href: string, alt: string) {
  return {
    root: {
      type: "root",
      version: 1,
      children: [
        {
          type: "paragraph",
          version: 1,
          children: [
            {
              type: "link",
              url: href,
              version: 1,
              children: [{ type: "text", text: "read", version: 1 }],
            },
          ],
        },
        { type: "image", version: 1, src: "/uploads/chart.png", altText: alt },
      ],
    },
  };
}

async function publish(
  t: TestNextly,
  data: Record<string, unknown>,
  status = "published"
): Promise<string> {
  const created = await t.nextly.create({
    collection: "posts",
    data: { ...data, status },
  });
  return String(created.item.id);
}

/** The rows the checks have kept, read directly. */
async function rows(t: TestNextly): Promise<Record<string, unknown>[]> {
  const { items } = await t.nextly.find({
    collection: PROBLEMS_SLUG,
    limit: 100,
    overrideAccess: true,
  });
  return items as Record<string, unknown>[];
}

/** Waits until `ready` holds of the kept rows, which a save's check writes after it. */
async function until(
  t: TestNextly,
  ready: (found: Record<string, unknown>[]) => boolean
): Promise<Record<string, unknown>[]> {
  for (let tries = 0; tries < 100; tries++) {
    const found = await rows(t);
    if (ready(found)) return found;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("the page's check never finished");
}

/** The kinds of problem the list holds for one page, in the list's order. */
function kindsOf(problems: Problem[], id: string): string[] {
  return problems.filter(p => p.subject.id === id).map(p => p.kind);
}

/** A page's row, once its check has written `checkedAt` past `after`. */
const checkedSince =
  (id: string, after = "") =>
  (found: Record<string, unknown>[]) =>
    found.some(
      row =>
        row.holderId === id &&
        typeof row.checkedAt === "string" &&
        row.checkedAt > after
    );

describe.each(getConfiguredTestDialects())(
  "the SEO problem list (%s)",
  dialect => {
    it("checks a saved page, and a fix clears its problem on the next save", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, {
        title:
          "A walk along the harbour at dawn, with every boat named and drawn",
        slug: "harbour",
        body: body("/blog/missing", ""),
      });
      const [first] = await until(t, checkedSince(id));

      let list = await problemList(ctx, CHECKS, everything);
      // No other page links to it yet either.
      expect(kindsOf(list.problems, id)).toEqual([
        "brokenLink",
        "noDescription",
        "orphanPage",
        "longTitle",
        "shareImage",
        "imageAlt",
      ]);
      const link = list.problems.find(p => p.kind === "brokenLink");
      expect(link).toMatchObject({
        subject: { type: "posts", id, detail: "/blog/harbour" },
        what: "Links to /blog/missing, which is not found",
        fix: { place: "page", tab: "content", field: "body" },
      });

      // The fixes: a shorter title, a description, a link to a page that
      // exists and alt text for the image.
      const other = await publish(t, { title: "Boats", slug: "boats" });
      await until(t, checkedSince(other));
      await t.nextly.update({
        collection: "posts",
        id,
        data: {
          title: "Harbour at dawn",
          excerpt: "A walk along the harbour.",
          body: body("/blog/boats", "A chart of the tides"),
          _overwrite: true,
        },
      });
      await until(t, checkedSince(id, String(first?.checkedAt)));

      list = await problemList(ctx, CHECKS, everything);
      // It links to Boats now; nothing links to it.
      expect(kindsOf(list.problems, id)).toEqual(["orphanPage", "shareImage"]);
    });

    it("counts the pages linking to each page and it links to, and lists a listed page no other page links to", async () => {
      const { t, ctx } = await boot(dialect);
      const boats = await publish(t, {
        title: "Boats",
        slug: "boats",
        excerpt: "Every boat in the harbour.",
      });
      const harbour = await publish(t, {
        title: "Harbour",
        slug: "harbour",
        excerpt: "A walk along the harbour.",
        // Two links to one page, one to itself and one outside the site:
        // one page out.
        body: {
          root: {
            type: "root",
            version: 1,
            children: [
              {
                type: "paragraph",
                version: 1,
                children: [
                  "/blog/boats",
                  "/blog/boats",
                  "/blog/harbour",
                  "https://elsewhere.com/x",
                ].map(url => ({
                  type: "link",
                  url,
                  version: 1,
                  children: [{ type: "text", text: "read", version: 1 }],
                })),
              },
            ],
          },
        },
      });
      await until(t, checkedSince(boats));
      await until(t, checkedSince(harbour));

      const list = await problemList(ctx, CHECKS, everything);
      const counts = (id: string) =>
        list.checked?.find(page => page.id === id)?.links;
      expect(counts(boats)).toEqual({ inbound: 1, outbound: 0 });
      expect(counts(harbour)).toEqual({ inbound: 0, outbound: 1 });
      expect(kindsOf(list.problems, harbour)).toContain("orphanPage");
      expect(kindsOf(list.problems, boats)).not.toContain("orphanPage");
      expect(list.problems.find(p => p.kind === "orphanPage")).toMatchObject({
        subject: { type: "posts", id: harbour, detail: "/blog/harbour" },
        what: "No other page links here",
      });
    });

    it("counts a link to a page's old address, which a redirect holds, for the page", async () => {
      const { t, ctx } = await boot(dialect);
      const boats = await publish(t, {
        title: "Boats",
        slug: "boats",
        excerpt: "Every boat in the harbour.",
      });
      await until(t, checkedSince(boats));
      // A published page's new address leaves a redirect from its old one.
      await t.nextly.update({
        collection: "posts",
        id: boats,
        data: { slug: "boats-of-the-harbour", _overwrite: true },
      });
      const harbour = await publish(t, {
        title: "Harbour",
        slug: "harbour",
        excerpt: "A walk along the harbour.",
        body: body("/blog/boats", "A chart of the tides"),
      });
      await until(t, checkedSince(harbour));

      const list = await problemList(ctx, CHECKS, everything);
      const counts = (id: string) =>
        list.checked?.find(page => page.id === id)?.links;
      expect(counts(harbour)).toEqual({ inbound: 0, outbound: 1 });
      expect(counts(boats)).toEqual({ inbound: 1, outbound: 0 });
      expect(kindsOf(list.problems, boats)).not.toContain("orphanPage");
      // Held by the redirect, so the link is not broken either.
      expect(kindsOf(list.problems, harbour)).not.toContain("brokenLink");
    });

    it("follows a pattern redirect with the address asked for, and only the redirect a visitor meets", async () => {
      const { t, ctx } = await boot(dialect);
      const boats = await publish(t, {
        title: "Boats",
        slug: "boats",
        excerpt: "Every boat in the harbour.",
      });
      const fallback = await publish(t, {
        title: "Fallback",
        slug: "fallback",
        excerpt: "Where old addresses land.",
      });
      await until(t, checkedSince(boats));
      await until(t, checkedSince(fallback));
      // `/old/*` carries the rest across; `/older/*` sends all to Fallback,
      // but the exact `/older/boats` answers before it.
      for (const [source, target] of [
        ["/old/*", "/blog/*"],
        ["/older/*", "/blog/fallback"],
        ["/older/boats", "/blog/boats"],
      ]) {
        await ctx.services.collections.withTransaction(tx =>
          putRedirect(ctx, tx, {
            locale: "en",
            origin: "person",
            source,
            target,
          })
        );
      }
      const linking = await publish(t, {
        title: "Linking",
        slug: "linking",
        excerpt: "Links to old addresses.",
        body: {
          root: {
            type: "root",
            version: 1,
            children: [
              {
                type: "paragraph",
                version: 1,
                children: ["/old/boats", "/older/boats"].map(url => ({
                  type: "link",
                  url,
                  version: 1,
                  children: [{ type: "text", text: "read", version: 1 }],
                })),
              },
            ],
          },
        },
      });
      await until(t, checkedSince(linking));

      const list = await problemList(ctx, CHECKS, everything);
      const counts = (id: string) =>
        list.checked?.find(page => page.id === id)?.links;
      expect(counts(boats)).toEqual({ inbound: 1, outbound: 0 });
      // The covering pattern is not the one met, so Fallback gets no link.
      expect(counts(fallback)).toEqual({ inbound: 0, outbound: 0 });
      expect(counts(linking)).toEqual({ inbound: 0, outbound: 1 });
    });

    it("follows a redirect to a full address on the site's own origin", async () => {
      const { t, ctx } = await boot(dialect);
      await t.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: {
          _overwrite: true,
          productionAddresses: ["https://example.com"],
        },
        overrideAccess: true,
      });
      const boats = await publish(t, {
        title: "Boats",
        slug: "boats",
        excerpt: "Every boat in the harbour.",
      });
      await until(t, checkedSince(boats));
      await ctx.services.collections.withTransaction(tx =>
        putRedirect(ctx, tx, {
          locale: "en",
          origin: "person",
          source: "/old-boats",
          target: "https://example.com/blog/boats",
        })
      );
      const harbour = await publish(t, {
        title: "Harbour",
        slug: "harbour",
        excerpt: "A walk along the harbour.",
        body: body("/old-boats", "A chart of the tides"),
      });
      await until(t, checkedSince(harbour));

      const list = await problemList(ctx, CHECKS, everything);
      expect(list.checked?.find(page => page.id === boats)?.links).toEqual({
        inbound: 1,
        outbound: 0,
      });
    });

    it("counts a link from a page of a type whose SEO is switched off", async () => {
      const { t, ctx } = await boot(dialect);
      const boats = await publish(t, {
        title: "Boats",
        slug: "boats",
        excerpt: "Every boat in the harbour.",
      });
      await until(t, checkedSince(boats));
      // A page of another type, still public, linking to Boats; its type's
      // SEO is then switched off, which keeps the page and its links.
      await savePage(ctx, {
        subject: {
          type: "guides",
          id: "g1",
          label: "Guide",
          detail: "/guides/g1",
        },
        locale: "en",
        problems: [],
        links: {
          to: [linkedPageKey("posts", boats, "en")],
          listed: true,
          home: false,
        },
        checkedAt: new Date().toISOString(),
      });
      await t.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: { _overwrite: true, typesWithSeoOff: ["guides"] },
        overrideAccess: true,
      });

      const list = await problemList(ctx, CHECKS, everything);
      expect(list.checked?.find(page => page.id === boats)?.links).toEqual({
        inbound: 1,
        outbound: 0,
      });
      expect(kindsOf(list.problems, boats)).not.toContain("orphanPage");
    });

    it("names no orphan of a page whose canonical names another address", async () => {
      const { t, ctx } = await boot(dialect);
      const moved = await publish(t, {
        title: "Moved",
        slug: "moved",
        excerpt: "First published elsewhere.",
        seo: {
          canonical: "https://first.example/moved",
          canonicalElsewhere: true,
        },
      });
      const own = await publish(t, {
        title: "Own",
        slug: "own",
        excerpt: "Its own page.",
      });
      await until(t, checkedSince(moved));
      await until(t, checkedSince(own));

      const list = await problemList(ctx, CHECKS, everything);
      // Left out of the sitemap by its canonical: no orphan, its counts kept.
      expect(kindsOf(list.problems, moved)).not.toContain("orphanPage");
      expect(list.checked?.find(page => page.id === moved)?.links).toEqual({
        inbound: 0,
        outbound: 0,
      });
      expect(kindsOf(list.problems, own)).toContain("orphanPage");
    });

    it("lists no problem of a type whose SEO is switched off, and lists it again once on", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      await until(t, checkedSince(id));
      expect(
        kindsOf((await problemList(ctx, CHECKS, everything)).problems, id)
      ).toContain("noDescription");

      const switchOff = (types: string[]) =>
        t.nextly.updateSingle({
          slug: SEO_SETTINGS_SLUG,
          data: { _overwrite: true, typesWithSeoOff: types },
          overrideAccess: true,
        });
      await switchOff(["posts"]);
      expect(
        kindsOf((await problemList(ctx, CHECKS, everything)).problems, id)
      ).toEqual([]);

      await switchOff([]);
      expect(
        kindsOf((await problemList(ctx, CHECKS, everything)).problems, id)
      ).toContain("noDescription");
    });

    it("stops asking for an address for a type whose SEO is switched off", async () => {
      const { t, ctx } = await boot(dialect);
      const noAddress = async () =>
        (await problemList(ctx, CHECKS, everything)).problems.filter(
          p => p.kind === "noAddress"
        );
      expect((await noAddress()).map(p => p.subject.label)).toEqual(["Notes"]);

      await t.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: { _overwrite: true, typesWithSeoOff: ["notes"] },
        overrideAccess: true,
      });
      expect(await noAddress()).toEqual([]);
    });

    it("lists a canonical naming another address, unless the page is confirmed to live elsewhere", async () => {
      const { t, ctx } = await boot(dialect);
      // First published on another site, and said so: the canonical is meant.
      const moved = await publish(t, {
        title: "Harbour",
        slug: "harbour",
        seo: {
          canonical: "https://first.example/harbour",
          canonicalElsewhere: true,
        },
      });
      // Another page of this site named, with nothing confirmed.
      const pointed = await publish(t, {
        title: "Boats",
        slug: "boats",
        seo: { canonical: "/blog/harbour" },
      });
      await until(
        t,
        found => checkedSince(moved)(found) && checkedSince(pointed)(found)
      );

      const list = await problemList(ctx, CHECKS, everything);
      expect(kindsOf(list.problems, moved)).not.toContain("canonical");
      expect(kindsOf(list.problems, pointed)).toContain("canonical");
    });

    it("shows a reader only the pages they may read, compared among those", async () => {
      const { t, ctx } = await boot(dialect);
      const a = await publish(t, { title: "Harbour", slug: "a" });
      const b = await publish(t, { title: "Harbour", slug: "b" });
      await until(t, found => checkedSince(a)(found) && checkedSince(b)(found));

      const list = await problemList(
        ctx,
        CHECKS,
        only(page => page.id === a)
      );
      expect(list.problems.some(p => p.subject.id === b)).toBe(false);
      // The title it shares is with a page the reader may not see.
      expect(kindsOf(list.problems, a)).not.toContain("sharedTitle");
      // The pages checked for them: theirs, not the one left out, whose
      // missing problems say nothing about it.
      expect(list.checked).toEqual([
        { type: "posts", id: a, links: { inbound: 0, outbound: 0 } },
      ]);
      expect((await problemList(ctx, CHECKS, everything)).checked).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "posts", id: a }),
          expect.objectContaining({ type: "posts", id: b }),
        ])
      );
    });

    it("lists a shared title on both pages, and forgets a deleted page", async () => {
      const { t, ctx } = await boot(dialect);
      const a = await publish(t, { title: "Harbour", slug: "a" });
      const b = await publish(t, { title: "Harbour", slug: "b" });
      await until(t, found => checkedSince(a)(found) && checkedSince(b)(found));

      let list = await problemList(ctx, CHECKS, everything);
      expect(kindsOf(list.problems, a)).toContain("sharedTitle");
      expect(kindsOf(list.problems, b)).toContain("sharedTitle");

      await t.nextly.delete({ collection: "posts", id: b });
      await until(t, found => !found.some(row => row.holderId === b));

      list = await problemList(ctx, CHECKS, everything);
      expect(kindsOf(list.problems, a)).not.toContain("sharedTitle");
      expect(kindsOf(list.problems, b)).toEqual([]);
    });

    it("keeps no row for a draft, which is not a public page", async () => {
      const { t, ctx } = await boot(dialect);
      const draft = await publish(t, { title: "Soon", slug: "soon" }, "draft");
      const live = await publish(t, { title: "Now", slug: "now" });
      await until(t, checkedSince(live));
      // The draft was saved first, and its check ran before the live one's.
      const list = await problemList(ctx, CHECKS, everything);
      expect(kindsOf(list.problems, draft)).toEqual([]);
      expect((await rows(t)).some(row => row.holderId === draft)).toBe(false);
    });

    it("lists what belongs to the whole site, and only the pages a reader may read", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      await until(t, checkedSince(id));

      const list = await problemList(ctx, CHECKS, everything);
      const site = list.problems.filter(p => p.subject.id === undefined);
      expect(site.map(p => [p.kind, p.subject.label, p.what])).toEqual([
        ["productionAddress", "Whole site", expect.any(String)],
        ["noAddress", "Notes", expect.any(String)],
        // With no site address, no page's structured data can be stated:
        // said once, of the whole site, not on every page.
        ["structuredData", "Whole site", "Missing: the site's address."],
      ]);

      const hidden = await problemList(
        ctx,
        CHECKS,
        only(page => page.type !== "posts")
      );
      expect(kindsOf(hidden.problems, id)).toEqual([]);
      expect(hidden.problems.map(p => p.kind)).toEqual([
        "productionAddress",
        "noAddress",
      ]);
      // A type with no address is named only to a reader of that type.
      const notNotes = await problemList(
        ctx,
        CHECKS,
        only(
          () => true,
          type => type !== "notes"
        )
      );
      expect(notNotes.problems.some(p => p.kind === "noAddress")).toBe(false);
    });

    it("a full check reads every public page, and a later change marks it out of date", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      await until(t, checkedSince(id));

      let list = await problemList(ctx, CHECKS, everything);
      expect(list.checkedAt).toBeUndefined();
      expect(list.due).toBe(true);

      await checkSite(ctx, CHECKS);
      list = await problemList(ctx, CHECKS, everything);
      expect(list).toMatchObject({
        pagesChecked: 1,
        outOfDate: false,
        due: false,
      });
      const checkedAt = String(list.checkedAt);

      // A day and a minute later, the list is due a full check again.
      const later = Date.parse(checkedAt) + 24 * 60 * 60 * 1000 + 60_000;
      expect((await problemList(ctx, CHECKS, everything, later)).due).toBe(
        true
      );

      const [before] = await rows(t).then(found =>
        found.filter(row => row.holderId === id)
      );
      await t.nextly.update({
        collection: "posts",
        id,
        data: { title: "Harbour at dawn", _overwrite: true },
      });
      await until(t, checkedSince(id, String(before?.checkedAt)));
      list = await problemList(ctx, CHECKS, everything);
      expect(list.outOfDate).toBe(true);
    });

    it("serving a page runs no check", async () => {
      const { t } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      const kept = await until(t, checkedSince(id));

      const route = createPublicContentRoute({
        collections: ["posts"],
        nextly: t.nextly,
        render: (entry: ContentEntry) => entry.title,
      });
      for (let served = 0; served < 3; served++) {
        const head = await route.generateMetadata({
          params: { slug: ["harbour"] },
        });
        expect(head.title).toBeDefined();
      }
      // Given a moment, as a save's check would have had.
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(await rows(t)).toEqual(kept);
    });

    it("lists saved redirects as not served until the site's Proxy runs, to who may see redirects", async () => {
      const { ctx } = await boot(dialect);
      const unserved = async (reader: Reader) =>
        (await problemList(ctx, CHECKS, reader)).problems.filter(
          p => p.kind === "proxyNotWired"
        );
      // No redirect saved: nothing is going unserved yet.
      expect(await unserved(everything)).toEqual([]);

      await ctx.services.collections.withTransaction(tx =>
        putRedirect(ctx, tx, {
          locale: "en",
          origin: "person",
          source: "/old",
          target: "/new",
        })
      );
      expect((await unserved(everything)).map(p => p.what)).toEqual([
        "1 redirect is saved but not served: proxy.ts is not wired, so no request has reached the site's Proxy.",
      ]);
      expect(await unserved({ ...everything, seesRedirects: false })).toEqual(
        []
      );

      // Once the Proxy has handled a request, the redirects are served.
      await recordProxySeen(ctx);
      expect(await unserved(everything)).toEqual([]);
    });

    it("a full check reports a redirect that takes more than one hop", async () => {
      const { ctx } = await boot(dialect);
      const save = (source: string, target: string) =>
        ctx.services.collections.withTransaction(tx =>
          putRedirect(ctx, tx, {
            locale: "en",
            origin: "person",
            source,
            target,
          })
        );
      // A redirect to an address a pattern added after it moves on again.
      await save("/a", "/new/x");
      await save("/b", "/elsewhere");
      await save("/new/*", "/newer/*");

      await checkSite(ctx, CHECKS);
      const list = await problemList(ctx, CHECKS, everything);
      expect(
        list.problems.filter(p => p.kind === "redirectChain").map(p => p.what)
      ).toEqual(["/a → /new/x → /newer/x"]);
    });

    it("a full check reports a page left out of the sitemap because another holds its address", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      await until(t, checkedSince(id));
      // As a deploy that moved another page onto /blog/harbour left it.
      await ctx.services.collections.withTransaction(tx =>
        ctx.publicAddresses.move(
          [
            { holder: { collection: "posts", id }, holds: [] },
            {
              holder: { collection: "posts", id: "p9", label: "Boats" },
              holds: [{ locale: "en", path: "/blog/harbour" }],
            },
          ],
          tx
        )
      );

      await checkSite(ctx, CHECKS);
      // Not shown to a reader who may not read the page left out.
      const hidden = await problemList(
        ctx,
        CHECKS,
        only(page => page.id !== id)
      );
      expect(hidden.problems.some(p => p.kind === "notListed")).toBe(false);
      const list = await problemList(ctx, CHECKS, everything);
      const left = list.problems.filter(p => p.kind === "notListed");
      expect(left.map(p => [p.subject.id, p.what])).toEqual([
        [
          id,
          "Its address /blog/harbour is held by another page, so it has no official address and isn't in the sitemap",
        ],
      ]);
    });

    it("a full check keeps a page it did not reach while the page is still public", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      await until(t, checkedSince(id));
      // A full check whose walk reached no page of posts, as one that
      // passed posts before this page was published.
      const publicAddresses = Object.create(ctx.publicAddresses, {
        held: { value: async () => ({ items: [] }) },
      }) as PluginContext["publicAddresses"];
      const walkedPast = Object.create(ctx, {
        publicAddresses: { value: publicAddresses },
      }) as PluginContext;
      await checkSite(walkedPast, CHECKS);
      expect((await rows(t)).some(row => row.holderId === id)).toBe(true);
    });

    it("follows an old unprefixed link on a site whose every language is prefixed, as the Proxy reads it", async () => {
      const seen: { ctx?: PluginContext } = {};
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        languageAddresses: { by: "prefix" },
        plugins: [seoWithContext(seen, ["posts"])],
        collections: [
          defineCollection({
            slug: "posts",
            localized: true,
            status: true,
            access: { read: () => true },
            fields: [
              text({ name: "title", localized: true }),
              text({ name: "slug", localized: true }),
              text({ name: "excerpt", localized: true }),
              richText({ name: "body", localized: true }),
            ],
            publicAddress: "/blog/{slug}",
          }),
        ],
      });
      const t = current;
      const ctx = seen.ctx;
      if (!ctx) throw new Error("the SEO plugin never started");
      seoContext = ctx;
      const boats = String(
        (
          await t.nextly.create({
            collection: "posts",
            locale: "en",
            data: {
              title: "Boats",
              slug: "boats",
              excerpt: "Boats.",
              status: "published",
            },
          })
        ).item.id
      );
      // An address from before the site had languages, kept in English.
      await ctx.services.collections.withTransaction(tx =>
        putRedirect(ctx, tx, {
          locale: "en",
          origin: "person",
          source: "/old-boats",
          target: "/blog/boats",
        })
      );
      await t.nextly.create({
        collection: "posts",
        locale: "en",
        data: {
          title: "Harbour",
          slug: "harbour",
          excerpt: "Harbour.",
          body: body("/old-boats", "A chart"),
          status: "published",
        },
      });
      await lastCatchUp();

      await checkSite(ctx, { ...CHECKS, targets: ["posts"] });
      const list = await problemList(
        ctx,
        { ...CHECKS, targets: ["posts"] },
        everything
      );
      expect(list.checked?.find(page => page.id === boats)?.links).toEqual({
        inbound: 1,
        outbound: 0,
      });
    });

    it("checks each language a page is published in", async () => {
      const seen: { ctx?: PluginContext } = {};
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        languageAddresses: { by: "prefix" },
        plugins: [seoWithContext(seen, ["posts"])],
        collections: [
          defineCollection({
            slug: "posts",
            localized: true,
            status: true,
            access: { read: () => true },
            fields: [
              text({ name: "title", localized: true }),
              text({ name: "slug", localized: true }),
              text({ name: "excerpt", localized: true }),
            ],
            publicAddress: "/blog/{slug}",
          }),
        ],
      });
      const t = current;
      const ctx = seen.ctx;
      if (!ctx) throw new Error("the SEO plugin never started");
      seoContext = ctx;
      // With no description in English, and one in German.
      const both = await t.nextly.create({
        collection: "posts",
        locale: "en",
        data: { title: "Harbour", slug: "harbour", status: "published" },
      });
      const id = String(both.item.id);
      await t.nextly.update({
        collection: "posts",
        id,
        locale: "de",
        data: {
          title: "Hafen",
          slug: "hafen",
          excerpt: "Ein Spaziergang am Hafen.",
          status: "published",
          _overwrite: true,
        },
      });
      await lastCatchUp();

      await checkSite(ctx, { ...CHECKS, targets: ["posts"] });
      const list = await problemList(ctx, CHECKS, everything);
      // Each language checked on its own, at its own address.
      const versions = list.problems
        .filter(p => p.subject.id === id && p.kind === "shareImage")
        .map(p => p.subject.detail)
        .sort();
      expect(versions).toEqual(["/blog/harbour", "/de/blog/hafen"]);
      const missing = list.problems
        .filter(p => p.kind === "noDescription")
        .map(p => [p.subject.id, p.subject.detail]);
      expect(missing).toEqual([[id, "/blog/harbour"]]);
    });

    it("a full check reads a batch of pages' entries together, not one by one", async () => {
      const { t, ctx } = await boot(dialect);
      // One after another: three saves at once can deadlock on MySQL.
      const ids: string[] = [];
      for (const slug of ["a", "b", "c"]) {
        ids.push(await publish(t, { title: slug, slug }));
      }
      await until(t, found => ids.every(id => checkedSince(id)(found)));
      // The plugin's context, with its reads of collections counted.
      const read: unknown[] = [];
      const collections = ctx.services.collections;
      const counted = Object.create(collections, {
        listEntries: {
          value: (...args: Parameters<typeof collections.listEntries>) => {
            if (args[0] === "posts") read.push(args[1]?.where);
            return collections.listEntries(...args);
          },
        },
      }) as typeof collections;
      const services = Object.create(ctx.services, {
        collections: { value: counted },
      }) as PluginContext["services"];
      const watched = Object.create(ctx, {
        services: { value: services },
      }) as PluginContext;

      await checkSite(watched, CHECKS);
      // The checks' reads of the entries: none of one entry alone, and one
      // of all three. (The sitemap's listing makes reads of its own.)
      const byId = read.filter(
        where => typeof where === "object" && where !== null && "id" in where
      ) as { id: { equals?: unknown; in?: unknown[] } }[];
      expect(byId.filter(where => where.id.equals !== undefined)).toEqual([]);
      expect(byId.filter(where => where.id.in !== undefined)).toHaveLength(1);
    });

    it("a full check forgets the rows of a collection that is no longer checked", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, { title: "Harbour", slug: "harbour" });
      await until(t, checkedSince(id));
      await savePage(ctx, {
        subject: { type: "removed", id: "9", label: "Gone" },
        locale: "en",
        problems: [],
        checkedAt: new Date().toISOString(),
      });
      await checkSite(ctx, CHECKS);
      const kept = await rows(t);
      expect(kept.some(row => row.holderCollection === "removed")).toBe(false);
      expect(kept.some(row => row.holderId === id)).toBe(true);
    });

    it("a full check keeps the list out of date where a page changed while it ran", async () => {
      const { t, ctx } = await boot(dialect);
      const a = await publish(t, { title: "A", slug: "a" });
      const b = await publish(t, { title: "B", slug: "b" });
      await until(t, found => checkedSince(a)(found) && checkedSince(b)(found));
      await checkSite(ctx, CHECKS);

      // B is deleted while the next full check walks the site.
      let deleted = false;
      const publicAddresses = Object.create(ctx.publicAddresses, {
        held: {
          value: async (
            args: Parameters<typeof ctx.publicAddresses.held>[0]
          ) => {
            const page = await ctx.publicAddresses.held(args);
            if (!deleted) {
              deleted = true;
              await t.nextly.delete({ collection: "posts", id: b });
              await until(t, found => !found.some(row => row.holderId === b));
            }
            return page;
          },
        },
      }) as PluginContext["publicAddresses"];
      const walking = Object.create(ctx, {
        publicAddresses: { value: publicAddresses },
      }) as PluginContext;
      await checkSite(walking, CHECKS);

      const list = await problemList(ctx, CHECKS, everything);
      expect(list.outOfDate).toBe(true);
    });

    it("checks a Single SEO is added to, on its save and in a full check", async () => {
      const seen: { ctx?: PluginContext } = {};
      const plugin = seoPlugin({ collections: ["posts"], singles: ["home"] });
      current = await createTestNextly({
        dialect,
        plugins: [
          {
            ...plugin,
            init(ctx) {
              seen.ctx = ctx;
              return plugin.init?.(ctx);
            },
          },
        ],
        collections: [
          defineCollection({
            slug: "posts",
            access: { read: () => true },
            fields: [text({ name: "title" }), text({ name: "slug" })],
            publicAddress: "/blog/{slug}",
          }),
        ],
        singles: [
          defineSingle({
            slug: "home",
            fields: [text({ name: "title" })],
            publicAddress: "/",
          }),
        ],
      });
      const t = current;
      const ctx = seen.ctx;
      if (!ctx) throw new Error("the SEO plugin never started");
      seoContext = ctx;
      await lastCatchUp();
      const checks = { ...CHECKS, targets: ["posts"], singles: ["home"] };
      const homeRow = (found: Record<string, unknown>[]) =>
        found.find(row => row.holderCollection === "single:home");

      // Saved with a title longer than Google shows: its save checks it.
      await t.nextly.updateSingle({
        slug: "home",
        data: { title: "W".repeat(40), _overwrite: true },
      });
      const [saved] = await until(t, found => homeRow(found) !== undefined);
      expect(saved).toBeDefined();
      let list = await problemList(ctx, checks, everything);
      const home = list.problems.filter(p => p.subject.type === "single:home");
      expect(home.map(p => p.kind)).toContain("longTitle");
      expect(home.find(p => p.kind === "longTitle")).toMatchObject({
        subject: { type: "single:home", detail: "/" },
        fix: { place: "page", tab: "seo", field: "metaTitle" },
      });

      // A full check reads it again, and forgets nothing of it.
      await t.nextly.delete({
        collection: PROBLEMS_SLUG,
        id: String(homeRow(await rows(t))?.id),
        overrideAccess: true,
      });
      await checkSite(ctx, checks);
      list = await problemList(ctx, checks, everything);
      expect(list.pagesChecked).toBe(1);
      expect(
        list.problems
          .filter(p => p.subject.type === "single:home")
          .map(p => p.kind)
      ).toContain("longTitle");
      // Shown only to a reader who may read it.
      const hidden = await problemList(
        ctx,
        checks,
        only(page => page.type !== "single:home")
      );
      expect(hidden.problems.some(p => p.subject.type === "single:home")).toBe(
        false
      );
    });

    it("checks a Single again when every language of it is published at once", async () => {
      const seen: { ctx?: PluginContext } = {};
      const plugin = seoPlugin({ collections: ["posts"], singles: ["home"] });
      current = await createTestNextly({
        dialect,
        plugins: [
          {
            ...plugin,
            init(ctx) {
              seen.ctx = ctx;
              return plugin.init?.(ctx);
            },
          },
        ],
        collections: [
          defineCollection({
            slug: "posts",
            access: { read: () => true },
            fields: [text({ name: "title" }), text({ name: "slug" })],
            publicAddress: "/blog/{slug}",
          }),
        ],
        singles: [
          defineSingle({
            slug: "home",
            localized: true,
            status: true,
            fields: [text({ name: "title", localized: true })],
            publicAddress: "/",
          }),
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      const t = current;
      const ctx = seen.ctx;
      if (!ctx) throw new Error("the SEO plugin never started");
      seoContext = ctx;
      await lastCatchUp();
      const checks = { ...CHECKS, targets: ["posts"], singles: ["home"] };
      const homeRows = (found: Record<string, unknown>[]) =>
        found.filter(row => row.holderCollection === "single:home");

      // Both languages saved as drafts, with a title longer than Google
      // shows: a draft is not a public page, so nothing is kept of it.
      for (const locale of ["en", "de"]) {
        await t.nextly.updateSingle({
          slug: "home",
          locale,
          data: { title: "W".repeat(40), status: "draft", _overwrite: true },
        });
      }
      const draftList = await problemList(ctx, checks, everything);
      expect(
        draftList.problems.some(p => p.subject.type === "single:home")
      ).toBe(false);
      expect(homeRows(await rows(t))).toEqual([]);

      // Every language published in one go is a save of the Single, so it is
      // checked again, as a publish of one language through a save is.
      const published = await t
        .getService<{
          publishAllLocales: (
            slug: string,
            options: Record<string, unknown>
          ) => Promise<{ success: boolean }>;
        }>("singleEntryService")
        .publishAllLocales("home", {
          overrideAccess: true,
          data: { _overwrite: true },
        });
      expect(published.success).toBe(true);
      await until(t, found => homeRows(found).length > 0);
      const list = await problemList(ctx, checks, everything);
      expect(
        list.problems
          .filter(p => p.subject.type === "single:home")
          .map(p => p.kind)
      ).toContain("longTitle");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a page saved inside a transaction (%s)",
  dialect => {
    it("is checked outside that transaction, so its check never shares the transaction's connection", async () => {
      // Whether each write of the problem list's rows was made while a
      // transaction its flow is inside was open.
      const inTransaction: boolean[] = [];
      const watcher: PluginDefinition = definePlugin({
        name: "@test/problem-writes",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          const adapter = getService("adapter");
          for (const hook of ["beforeCreate", "beforeUpdate"] as const) {
            ctx.hooks.on(hook, PROBLEMS_SLUG, () => {
              inTransaction.push(adapter.transactionOpenInFlow());
            });
          }
        },
      });
      const seen: { ctx?: PluginContext } = {};
      current = await createTestNextly({
        dialect,
        plugins: [seoWithContext(seen, ["posts"]), watcher],
        collections: [
          defineCollection({
            slug: "posts",
            status: true,
            access: { read: () => true },
            fields: [text({ name: "title" }), text({ name: "slug" })],
            publicAddress: "/blog/{slug}",
          }),
        ],
      });
      const t = current;
      const ctx = seen.ctx;
      if (!ctx) throw new Error("the SEO plugin never started");
      const id = await publish(t, { title: "Before", slug: "before" });
      await until(t, checkedSince(id));
      inTransaction.length = 0;

      // A save on a transaction its hook runs inside, held open a while as a
      // longer transaction would be, so its check starts before it ends.
      await ctx.services.collections.withTransaction(async transaction => {
        await ctx.services.collections.updateEntryInTransaction(
          transaction,
          "posts",
          id,
          { title: "Changed", _overwrite: true },
          { as: "system" }
        );
        await new Promise(resolve => setTimeout(resolve, 500));
      });
      await until(t, found =>
        found.some(row => row.holderId === id && row.title === "Changed")
      );

      expect(inTransaction.length).toBeGreaterThan(0);
      expect(inTransaction).not.toContain(true);
    });

    it("lists a page the sitemap holds while an own robots.txt rule blocks it, and drops it once the rule goes", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await publish(t, {
        title: "Harbour at dawn",
        slug: "harbour",
        excerpt: "A walk along the harbour.",
      });
      await until(t, checkedSince(id));
      await checkSite(ctx, CHECKS);
      expect((await problemList(ctx, CHECKS, everything)).outOfDate).toBe(
        false
      );

      const text = "User-agent: *\nDisallow: /search\nDisallow: /blog";
      await t.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: { _overwrite: true, robotsRules: { text } },
      });
      // A settings save can change many pages' results: the full check says so.
      await until(t, found => found.some(row => row.outOfDate === true));
      // The sitemap lists every collection here.
      const listed = { ...CHECKS, sitemap: {} };
      await checkSite(ctx, listed);
      let list = await problemList(ctx, listed, everything);
      expect(list.problems.find(p => p.kind === "robotsBlocked")).toMatchObject(
        {
          subject: { type: "posts", id, detail: "/blog/harbour" },
          what: "Line 3 of your own robots.txt rules keeps crawlers away: Disallow: /blog",
          fix: { place: "settings", tab: "crawlers" },
        }
      );

      // A site that serves its own robots.txt, the plugin's switched off,
      // is not told the plugin's rules block anything.
      await checkSite(ctx, { ...listed, servesRobots: false });
      list = await problemList(ctx, listed, everything);
      expect(kindsOf(list.problems, id)).not.toContain("robotsBlocked");
      // Nor is a site whose own robots.txt file wins over the plugin's.
      await checkSite(ctx, {
        ...listed,
        siteServesOwnRobots: () => Promise.resolve(true),
      });
      list = await problemList(ctx, listed, everything);
      expect(kindsOf(list.problems, id)).not.toContain("robotsBlocked");
      // A page the sitemap does not list is not one it lists and blocks.
      await checkSite(ctx, { ...listed, sitemap: { collections: ["notes"] } });
      list = await problemList(ctx, listed, everything);
      expect(kindsOf(list.problems, id)).not.toContain("robotsBlocked");
      await checkSite(ctx, listed);
      list = await problemList(ctx, listed, everything);
      expect(kindsOf(list.problems, id)).toContain("robotsBlocked");

      await t.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: { _overwrite: true, robotsRules: null },
      });
      await checkSite(ctx, listed);
      list = await problemList(ctx, listed, everything);
      expect(kindsOf(list.problems, id)).not.toContain("robotsBlocked");
    });
  }
);
