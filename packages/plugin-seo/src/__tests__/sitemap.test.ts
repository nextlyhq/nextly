import { slugToPath } from "nextly/route-path";
import { describe, expect, it, vi } from "vitest";

import {
  buildSitemapUrls,
  defaultUrlForEntry,
  escapeXml,
  generateSitemap,
  MAX_SITEMAP_URLS,
  resolveBaseOrigin,
  serializeSitemap,
  type SitemapServices,
} from "../sitemap";

/**
 * A stub `listEntries` that returns fixed pages keyed by collection, paging by
 * the 1-indexed `page` exactly as the real managed facade does, so a test can
 * assert the query passed AND the pagination loop without a real boot.
 */
function stubServices(
  pages: Record<string, Array<Record<string, unknown>[]>>,
  spy?: ReturnType<typeof vi.fn>,
  // Collections WITHOUT the built-in lifecycle. Anything not listed here is
  // treated as `status: true`, matching the common content-collection case.
  statusless: string[] = []
): SitemapServices {
  return {
    collections: {
      async getCollection(slug) {
        return { status: !statusless.includes(slug) };
      },
      async listEntries(slug, query, opts) {
        spy?.(slug, query, opts);
        const collectionPages = pages[slug] ?? [];
        const page = query.pagination?.page ?? 1;
        const data = collectionPages[page - 1] ?? [];
        return {
          data,
          pagination: {
            // More pages remain after this 1-indexed page.
            hasMore: page < collectionPages.length,
          },
        };
      },
    },
  };
}

describe("escapeXml", () => {
  it("escapes all five XML entities", () => {
    expect(escapeXml(`a & b < c > d " e ' f`)).toBe(
      "a &amp; b &lt; c &gt; d &quot; e &apos; f"
    );
  });
});

describe("defaultUrlForEntry", () => {
  it("builds /<collection>/<slug>", () => {
    expect(defaultUrlForEntry({ slug: "hello" }, "posts")).toBe("/posts/hello");
  });

  it("writes an Urdu address percent-encoded per segment, as the content route serves it", () => {
    const urdu = "ہمارے-بارے-میں";
    const loc = defaultUrlForEntry({ slug: `about/${urdu}` }, "pages", "");
    expect(loc).toBe(
      "/about/%DB%81%D9%85%D8%A7%D8%B1%DB%92-%D8%A8%D8%A7%D8%B1%DB%92-%D9%85%DB%8C%DA%BA"
    );
    // The same string the route's own path names, which links, canonical
    // tags and redirects use: one serialiser.
    expect(loc).toBe(slugToPath(`about/${urdu}`));
  });

  it("writes an address as stored, as the content route matches it", () => {
    expect(defaultUrlForEntry({ slug: "caf\u00E9" }, "posts")).toBe(
      "/posts/caf%C3%A9"
    );
    expect(defaultUrlForEntry({ slug: "cafe\u0301" }, "posts")).toBe(
      "/posts/cafe%CC%81"
    );
  });

  it("returns null for a missing or blank slug so the caller skips it", () => {
    expect(defaultUrlForEntry({}, "posts")).toBeNull();
    expect(defaultUrlForEntry({ slug: "   " }, "posts")).toBeNull();
  });

  it("percent-encodes an unsafe slug into a valid URL segment", () => {
    expect(defaultUrlForEntry({ slug: "hello world" }, "posts")).toBe(
      "/posts/hello%20world"
    );
    expect(defaultUrlForEntry({ slug: "café" }, "posts")).toBe(
      "/posts/caf%C3%A9"
    );
  });

  // The four ways this used to disagree with the route that serves the page.
  // Each asserts the value `slugToStaticParam` already decides, so the sitemap
  // and the canonical cannot drift apart again.

  it("keeps a nested slug's separators as separators, not %2F", () => {
    // The catch-all route serves `docs/getting-started` as two segments.
    // Encoding the slug whole produced one segment naming nothing.
    expect(defaultUrlForEntry({ slug: "docs/getting-started" }, "pages")).toBe(
      "/pages/docs/getting-started"
    );
    expect(defaultUrlForEntry({ slug: "a/b/c" }, "pages")).toBe("/pages/a/b/c");
  });

  it("skips a slug the route will not serve rather than advertising it", () => {
    // Each of these makes `slugToStaticParam` return null, so the route answers
    // notFound() — a <loc> for one lists a URL that 404s or resolves elsewhere.
    expect(defaultUrlForEntry({ slug: ".." }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "a//b" }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "/leading" }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "trailing/" }, "pages")).toBeNull();
  });

  it("refuses a reserved slug under EVERY mount, because the route does", () => {
    // The route joins its catch-all params — which exclude the static mount
    // prefix — and checks the denylist on that, so a page stored as `admin`
    // reaches notFound() wherever it is mounted. Listing `/pages/admin` because
    // that final URL looks unreserved would advertise a dead link.
    expect(defaultUrlForEntry({ slug: "admin" }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "api/keys" }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "sitemap.xml" }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "admin" }, "pages", "/blog")).toBeNull();
    expect(defaultUrlForEntry({ slug: "admin" }, "pages", "")).toBeNull();
  });

  it("does not re-encode an already-escaped mount prefix", () => {
    // The prefix is a caller-supplied pathname; only the route-derived segments
    // are encoded. Encoding it twice names a different mount.
    expect(
      defaultUrlForEntry({ slug: "about" }, "pages", "/docs%20archive")
    ).toBe("/docs%20archive/about");
    expect(defaultUrlForEntry({ slug: "a b" }, "pages", "/caf%C3%A9")).toBe(
      "/caf%C3%A9/a%20b"
    );
  });

  it("refuses a basePath carrying URL syntax rather than emitting a wrong URL", () => {
    // `/docs?lang=en` would reach URL resolution as a query, advertising a
    // location the route never serves. A misconfiguration should be an error,
    // not a sitemap of subtly wrong URLs.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs?lang=en")
    ).toThrow(/basePath must be a path prefix/);
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs#top")
    ).toThrow(/basePath must be a path prefix/);
  });

  it("mounts a collection at a declared basePath", () => {
    expect(defaultUrlForEntry({ slug: "about" }, "pages", "")).toBe("/about");
    expect(defaultUrlForEntry({ slug: "about" }, "pages", "/site")).toBe(
      "/site/about"
    );
    // Normalized so a caller's trailing slash or missing leading slash still
    // concatenates to one clean path.
    expect(defaultUrlForEntry({ slug: "about" }, "pages", "/site/")).toBe(
      "/site/about"
    );
    expect(defaultUrlForEntry({ slug: "about" }, "pages", "site")).toBe(
      "/site/about"
    );
  });

  it("refuses control characters, which URL parsing deletes rather than encodes", () => {
    // A tab, CR or LF is REMOVED by `new URL()`, so `/docs\nadmin` reaches the
    // origin as `/docsadmin` — a mount nobody wrote, advertised silently.
    // `.trim()` only removes them at the ends; an embedded one survives.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs\nadmin")
    ).toThrow(/must not contain control characters/);
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs\tadmin")
    ).toThrow(/must not contain control characters/);
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs\radmin")
    ).toThrow(/must not contain control characters/);
    // The whole C0 range, not just the three that are stripped: the rest are
    // percent-encoded, which is visible rather than silent but still names a
    // mount nobody configured. Written as an escape so this file carries no
    // literal control character of its own.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs\u0001x")
    ).toThrow(/must not contain control characters/);
  });

  it("refuses a protocol-relative or absolute mount rather than rewriting it", () => {
    // `//host/path` is authority syntax, and URL resolution reads it as a HOST:
    // `//docs/a` against https://x.com resolves to https://docs/a, off-origin,
    // which the origin check silently drops. Collapsing it to `/docs` instead
    // would trade that silent omission for a silent redirection onto the site's
    // own origin — `//cdn.example/blog` plainly means a host, so neither reading
    // can be dismissed and neither is guessed at.
    expect(() => defaultUrlForEntry({ slug: "a" }, "pages", "//docs")).toThrow(
      /not a protocol-relative URL/
    );
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "//cdn.example/blog")
    ).toThrow(/not a protocol-relative URL/);
    // A full URL is a whole location, not a prefix. Left alone the leading-slash
    // and collapse steps would emit `/https:/cdn.example/blog`, a path naming a
    // scheme on the site's own origin.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "https://cdn.example/blog")
    ).toThrow(/not a URL with a scheme/);
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "http://x/y")
    ).toThrow(/not a URL with a scheme/);
  });

  it("collapses an INTERNAL doubled separator, which carries no ambiguity", () => {
    // No scheme and no authority — just a doubled separator, which the route
    // normalizes the same way for its own slugs.
    expect(defaultUrlForEntry({ slug: "a" }, "pages", "/a//b")).toBe("/a/b/a");
    expect(defaultUrlForEntry({ slug: "a" }, "pages", "/x///y")).toBe("/x/y/a");
  });

  it("skips an empty slug under every mount, declared or not", () => {
    // Whether a mount's own root is served depends on the bracket count of the
    // route file — `[...slug]` matches no segments and 404s there, `[[...slug]]`
    // serves it — and basePath names the prefix, not that. Declaring a mount is
    // not a claim that its root is routable, so this does not infer one.
    expect(defaultUrlForEntry({ slug: "" }, "pages")).toBeNull();
    expect(defaultUrlForEntry({ slug: "" }, "pages", "")).toBeNull();
    expect(defaultUrlForEntry({ slug: "" }, "pages", "/site")).toBeNull();
  });

  it("refuses a basePath whose dot segments would escape the mount", () => {
    // `/docs/../admin` resolves to `/admin` before the request is sent, so the
    // prefix escapes itself and can land on a reserved root.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs/../admin")
    ).toThrow(/must not contain/);
    // Percent-encoded dots decode to the same thing, so the encoded spelling
    // cannot be used to evade the check.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs/%2e%2e/admin")
    ).toThrow(/must not contain/);
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs/./x")
    ).toThrow(/must not contain/);
    // A name that merely CONTAINS dots is a legitimate segment and is kept.
    expect(defaultUrlForEntry({ slug: "a" }, "pages", "/docs/v1.2")).toBe(
      "/docs/v1.2/a"
    );
  });

  it("refuses a backslash, which the URL parser reads as a separator", () => {
    // On an http(s) origin `\` separates path segments, so `/docs\..\admin` is
    // one segment to a check that splits on "/" and three to URL resolution —
    // which would carry the dot-segment escape straight past the check above.
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs\\..\\admin")
    ).toThrow(/must not contain a backslash/);
    expect(() =>
      defaultUrlForEntry({ slug: "a" }, "pages", "/docs\\x")
    ).toThrow(/must not contain a backslash/);
  });
});

describe("buildSitemapUrls", () => {
  it("reads only published entries, as system", async () => {
    const spy = vi.fn();
    const services = stubServices({ posts: [[{ slug: "a" }]] }, spy);

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    const [, query, opts] = spy.mock.calls[0];
    expect(query).toMatchObject({
      where: { status: { equals: "published" } },
    });
    expect(opts).toEqual({ as: "system" });
  });

  it("pages with a stable unique sort so pages never overlap or skip", async () => {
    const spy = vi.fn();
    const services = stubServices({ posts: [[{ slug: "a" }]] }, spy);

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    const [, query] = spy.mock.calls[0];
    expect(query.sort).toEqual({ field: "id", direction: "asc" });
  });

  it("advertises a declared canonical on the site's production address instead of the generated URL", async () => {
    const services = stubServices({
      posts: [
        [
          { slug: "a", seo: { canonical: "https://x.com/real-a" } },
          { slug: "b" },
        ],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      productionAddresses: ["https://x.com"],
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/real-a",
      "https://x.com/posts/b",
    ]);
  });

  it("reads the production addresses the SEO settings hold, as the head does", async () => {
    const services = stubServices({
      posts: [
        [{ slug: "a", seo: { canonical: "https://x.de/a" } }, { slug: "b" }],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      productionAddresses: ["https://x.com", "https://x.de"],
    });

    // The canonical is on another of the site's addresses, so this sitemap
    // leaves it to that address's.
    expect(urls.map(u => u.loc)).toEqual(["https://x.com/posts/b"]);
  });

  it("reads only the addresses it is passed, never NEXTLY_PRODUCTION_ADDRESSES itself", async () => {
    // Core reads the variable and hands it to plugins; a caller passes the
    // list it serves.
    vi.stubEnv("NEXTLY_PRODUCTION_ADDRESSES", "https://x.com,https://x.de");
    try {
      const services = stubServices({
        posts: [
          [{ slug: "a", seo: { canonical: "https://x.de/a" } }, { slug: "b" }],
        ],
      });

      const urls = await buildSitemapUrls(services, {
        collections: ["posts"],
        baseUrl: "https://x.com",
        productionAddresses: ["https://x.com"],
      });

      // Only x.com is the site's, so x.de is off it and the generated URL stays.
      expect(urls.map(u => u.loc)).toEqual([
        "https://x.com/posts/a",
        "https://x.com/posts/b",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("applies basePath per collection, including the site root", async () => {
    const services = stubServices({
      pages: [[{ slug: "about" }, { slug: "" }]],
      posts: [[{ slug: "hello" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["pages", "posts"],
      baseUrl: "https://x.com",
      basePath: collection => (collection === "posts" ? "/blog" : ""),
    });

    // `pages` is mounted at the root so its entries carry no prefix; `posts`
    // carries the declared one. The empty slug is skipped under both, because
    // whether a mount's root is routable is not something this can know.
    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/about",
      "https://x.com/blog/hello",
    ]);
  });

  it("excludes a collection whose basePath is null WITHOUT reading it", async () => {
    const listSpy = vi.fn();
    const metaSpy = vi.fn();
    const base = stubServices(
      { pages: [[{ slug: "about" }]], secret: [[{ slug: "hidden" }]] },
      listSpy
    );
    // BOTH service methods are recorded. Watching `listEntries` alone leaves the
    // metadata read unwatched, and a regression that resolves the collection
    // before consulting basePath returns the same URLs and passes.
    const services: SitemapServices = {
      collections: {
        getCollection: async (slug, ctx) => {
          metaSpy(slug);
          return base.collections.getCollection(slug, ctx);
        },
        listEntries: base.collections.listEntries,
      },
    };

    const urls = await buildSitemapUrls(services, {
      collections: ["pages", "secret"],
      baseUrl: "https://x.com",
      basePath: collection => (collection === "secret" ? null : ""),
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/about"]);
    // The exclusion happens before either read, so the excluded collection costs
    // no queries at all — asserted on the calls rather than on the output,
    // which would look identical if it had been read and then filtered.
    expect(listSpy.mock.calls.map(c => c[0])).toEqual(["pages"]);
    expect(metaSpy.mock.calls.map(c => c[0])).toEqual(["pages"]);
  });

  it("rejects a malformed basePath even when the collection has no entries", async () => {
    // Validation must not depend on there being content: an empty collection
    // would otherwise accept a mount carrying URL syntax and silently return an
    // empty sitemap instead of reporting the misconfiguration.
    const services = stubServices({ posts: [[]] });

    await expect(
      buildSitemapUrls(services, {
        collections: ["posts"],
        baseUrl: "https://x.com",
        basePath: "/docs?lang=en",
      })
    ).rejects.toThrow(/basePath must be a path prefix/);
  });

  it("ignores basePath when a custom urlFor owns the whole path", async () => {
    const services = stubServices({ posts: [[{ slug: "hello" }]] });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      basePath: "/ignored",
      urlFor: entry => `/custom/${String(entry.slug)}`,
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/custom/hello"]);
  });

  it("does not CALL a basePath function when a custom urlFor is supplied", async () => {
    const services = stubServices({ posts: [[{ slug: "hello" }]] });
    const basePath = vi.fn(() => null);

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      // Returning null would EXCLUDE the collection. "Ignored" has to mean the
      // callback never runs, not merely that its string result goes unused —
      // otherwise the exclusion path silently overrides the custom mapper.
      basePath,
      urlFor: entry => `/custom/${String(entry.slug)}`,
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/custom/hello"]);
    expect(basePath).not.toHaveBeenCalled();
  });

  it("drops an entry confirmed to live on another host", async () => {
    // A sitemap lists only its own host's URLs: a page that first appeared
    // elsewhere belongs in that site's sitemap.
    const services = stubServices({
      posts: [
        [
          {
            slug: "a",
            seo: {
              canonical: "https://other.example/a",
              canonicalElsewhere: true,
            },
          },
          { slug: "b" },
        ],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/posts/b"]);
  });

  it("drops an entry whose canonical is on another of the site's production addresses", async () => {
    // The head takes a canonical on any address the site is served from, so
    // the page is the copy at that address, which that address's sitemap
    // lists: this one leaves it out.
    const services = stubServices({
      posts: [
        [{ slug: "a", seo: { canonical: "https://x.de/a" } }, { slug: "b" }],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      productionAddresses: ["https://x.com", "https://x.de"],
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/posts/b"]);
  });

  it("with no production address named, takes no canonical on the sitemap's own host", async () => {
    // The page's head reads the same production addresses, none here, so it
    // keeps the page's own address; the sitemap must list that one too.
    const services = stubServices({
      posts: [[{ slug: "copy", seo: { canonical: "https://x.com/original" } }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/posts/copy"]);
  });

  it("lists an entry at its own address where its canonical is no address", async () => {
    // A slash then a backslash is no address, and must not stop the rest.
    const services = stubServices({
      posts: [[{ slug: "a", seo: { canonical: "/\\" } }, { slug: "b" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/posts/a",
      "https://x.com/posts/b",
    ]);
  });

  it("lists an entry at its own address where an off-host canonical is not confirmed", async () => {
    // An unconfirmed address on another host is not the page's canonical,
    // as the page's head ignores it too.
    const services = stubServices({
      posts: [
        [
          { slug: "a", seo: { canonical: "https://other.example/a" } },
          { slug: "b" },
        ],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/posts/a",
      "https://x.com/posts/b",
    ]);
  });

  it("treats a scheme mismatch as another origin, so an unconfirmed one keeps the entry's own address", async () => {
    // Same host but http vs https is a distinct URL to a crawler: not this
    // site's canonical, so the entry is listed at its own address.
    const services = stubServices({
      posts: [
        [{ slug: "a", seo: { canonical: "http://x.com/a" } }, { slug: "b" }],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/posts/a",
      "https://x.com/posts/b",
    ]);
  });

  it("honors a urlFor exclusion even when the entry has a canonical", async () => {
    const services = stubServices({
      posts: [[{ slug: "drop", seo: { canonical: "https://x.com/keep" } }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      // urlFor opts the entry out; the canonical must not resurrect it.
      urlFor: () => null,
    });

    expect(urls).toEqual([]);
  });

  it("resolves a relative canonical against baseUrl (loc must be absolute)", async () => {
    const services = stubServices({
      posts: [[{ slug: "a", seo: { canonical: "/about" } }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls[0].loc).toBe("https://x.com/about");
  });

  it("ignores a non-http(s) canonical and falls back to the generated URL", async () => {
    const services = stubServices({
      posts: [[{ slug: "a", seo: { canonical: "mailto:hi@example.com" } }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    // A mailto: is not a crawlable location, so the generated URL wins.
    expect(urls[0].loc).toBe("https://x.com/posts/a");
  });

  it("does not filter by status on a status-less collection", async () => {
    // `notes` has no lifecycle: the read must carry NO status filter, so a
    // user-defined `status` field is never wrongly filtered.
    const spy = vi.fn();
    const services = stubServices({ notes: [[{ slug: "a" }]] }, spy, ["notes"]);

    await buildSitemapUrls(services, {
      collections: ["notes"],
      baseUrl: "https://x.com",
    });

    const [, query] = spy.mock.calls[0];
    expect(query.where).toBeUndefined();
  });

  it("maps entries to absolute loc + ISO lastModified", async () => {
    const services = stubServices({
      posts: [[{ slug: "a", updatedAt: "2026-01-02T03:04:05.000Z" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls).toEqual([
      {
        loc: "https://x.com/posts/a",
        lastModified: "2026-01-02T03:04:05.000Z",
      },
    ]);
  });

  it("pages through every result rather than truncating at the first page", async () => {
    // Two pages of two — a first-page-only read would drop c and d.
    const services = stubServices({
      posts: [
        [{ slug: "a" }, { slug: "b" }],
        [{ slug: "c" }, { slug: "d" }],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      pageSize: 2,
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/posts/a",
      "https://x.com/posts/b",
      "https://x.com/posts/c",
      "https://x.com/posts/d",
    ]);
  });

  it("advances the page number instead of re-reading page one", async () => {
    // The managed service pages by `page`, not `offset`; advancing anything but
    // `page` would re-request page one forever while `hasMore` stayed true.
    const spy = vi.fn();
    const services = stubServices(
      { posts: [[{ slug: "a" }], [{ slug: "b" }]] },
      spy
    );

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      pageSize: 1,
    });

    const pages = spy.mock.calls.map(
      ([, query]: [string, { pagination?: { page?: number } }]) =>
        query.pagination?.page
    );
    expect(pages).toEqual([1, 2]);
  });

  it("caps the requested page size at the service maximum", async () => {
    const spy = vi.fn();
    const services = stubServices({ posts: [[{ slug: "a" }]] }, spy);

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      pageSize: 5000,
    });

    const [, query] = spy.mock.calls[0];
    expect(query.pagination?.limit).toBe(500);
  });

  it("projects only the sitemap columns for the default urlFor", async () => {
    const spy = vi.fn();
    const services = stubServices({ posts: [[{ slug: "a" }]] }, spy);

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    const [, query] = spy.mock.calls[0];
    expect(query.select).toEqual({ slug: true, seo: true, updatedAt: true });
  });

  it("leaves seo out of the projection for a collection without the seo group", async () => {
    // A collection handed to the builder directly need not carry the plugin's
    // fields, and a read naming a field the collection does not have is one a
    // stricter read refuses, which would end the whole sitemap. Its entries
    // are still listed; they just have no noindex or canonical to honour.
    const spy = vi.fn();
    const base = stubServices({ posts: [[{ slug: "a" }]] }, spy);
    const services: SitemapServices = {
      collections: {
        getCollection: async () => ({
          status: true,
          fields: [{ name: "title", type: "text" }],
        }),
        listEntries: base.collections.listEntries,
      },
    };

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    const [, query] = spy.mock.calls[0];
    expect(query.select).toEqual({ slug: true, updatedAt: true });
    expect(urls.map(url => url.loc)).toEqual(["https://x.com/posts/a"]);
  });

  it("keeps seo in the projection where the collection has the group", async () => {
    const spy = vi.fn();
    const base = stubServices({ posts: [[{ slug: "a" }]] }, spy);
    const services: SitemapServices = {
      collections: {
        getCollection: async () => ({
          status: true,
          fields: [{ name: "seo", type: "group", fields: [] }],
        }),
        listEntries: base.collections.listEntries,
      },
    };

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    const [, query] = spy.mock.calls[0];
    expect(query.select).toEqual({ slug: true, seo: true, updatedAt: true });
  });

  it("fetches full rows (no projection) for a custom urlFor", async () => {
    const spy = vi.fn();
    const services = stubServices({ posts: [[{ slug: "a" }]] }, spy);

    await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      urlFor: entry => `/${entry.slug}`,
    });

    const [, query] = spy.mock.calls[0];
    expect(query.select).toBeUndefined();
  });

  it("throws on a baseUrl that is not an absolute http(s) origin", async () => {
    const services = stubServices({ posts: [[{ slug: "a" }]] });

    for (const bad of [
      "example.com", // no scheme
      "https://x.com/cms", // has a path
      "https://x.com?q=1", // has a query
      "https://user:pass@x.com", // credentials
    ]) {
      await expect(
        buildSitemapUrls(services, { collections: ["posts"], baseUrl: bad })
      ).rejects.toThrow(/absolute http/i);
    }
  });

  it("bounds the document to the byte limit", async () => {
    const services = stubServices({
      posts: [[{ slug: "a" }, { slug: "b" }, { slug: "c" }]],
    });

    // Budget just enough for the wrapper plus a single entry.
    const oneUrlDoc = serializeSitemap([{ loc: "https://x.com/posts/a" }]);
    const maxBytes = new TextEncoder().encode(oneUrlDoc).length + 2;

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      maxBytes,
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/posts/a"]);
  });

  it("returns empty when even the first entry exceeds the byte cap", async () => {
    const services = stubServices({ posts: [[{ slug: "a" }]] });

    // Budget holds the wrapper but not a single entry.
    const emptyDoc = serializeSitemap([]);
    const maxBytes = new TextEncoder().encode(emptyDoc).length + 5;

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      maxBytes,
    });

    // The hard cap wins over emitting a single oversized document.
    expect(urls).toEqual([]);
  });

  it("rejects a non-finite maxBytes rather than disabling the cap", async () => {
    const services = stubServices({ posts: [[{ slug: "a" }]] });

    await expect(
      buildSitemapUrls(services, {
        collections: ["posts"],
        baseUrl: "https://x.com",
        maxBytes: Number.NaN,
      })
    ).rejects.toThrow(/finite/i);
  });

  it("throws when maxBytes cannot hold the document wrapper", async () => {
    const services = stubServices({ posts: [[{ slug: "a" }]] });

    // A tiny, zero, or negative budget can't hold the wrapper — never silently
    // fall back to the 50 MB default.
    for (const maxBytes of [10, 0, -1]) {
      await expect(
        buildSitemapUrls(services, {
          collections: ["posts"],
          baseUrl: "https://x.com",
          maxBytes,
        })
      ).rejects.toThrow(/minimum/i);
    }
  });

  it("drops a location longer than the protocol limit", async () => {
    const longSlug = "a".repeat(3000);
    const services = stubServices({
      posts: [[{ slug: longSlug }, { slug: "ok" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    // The 3,000-char loc exceeds 2,048 and is skipped; the short one remains.
    expect(urls.map(u => u.loc)).toEqual(["https://x.com/posts/ok"]);
  });

  it("drops a custom urlFor path that carries credentials", async () => {
    const services = stubServices({
      posts: [[{ slug: "a" }, { slug: "b" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      urlFor: entry =>
        entry.slug === "a" ? "https://user:pass@x.com/a" : "/b",
    });

    // Same-origin but credential-bearing → dropped; the clean one remains.
    expect(urls.map(u => u.loc)).toEqual(["https://x.com/b"]);
  });

  it("percent-encodes and origin-checks a custom urlFor path", async () => {
    const services = stubServices({
      posts: [[{ slug: "a" }, { slug: "evil" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      urlFor: entry =>
        // A space needs encoding; an absolute off-origin URL must be dropped.
        entry.slug === "evil" ? "https://evil.com/x" : "/people/John Doe",
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/people/John%20Doe"]);
  });

  it("ignores a same-origin canonical that carries credentials", async () => {
    const services = stubServices({
      posts: [[{ slug: "a", seo: { canonical: "https://user:pass@x.com/a" } }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    // Credentials must never reach a public <loc>; fall back to the generated URL.
    expect(urls[0].loc).toBe("https://x.com/posts/a");
  });

  it("bounds the document to the sitemap URL limit", async () => {
    // One page per 500 rows; produce one more than the limit and confirm the
    // output stops at the cap (removing the cap would return them all).
    const overflowPages: Record<string, string>[][] = [];
    let made = 0;
    while (made <= MAX_SITEMAP_URLS) {
      const page = Array.from({ length: 500 }, (_, i) => ({
        slug: `s${made + i}`,
      }));
      overflowPages.push(page);
      made += 500;
    }
    const services = stubServices({ posts: overflowPages });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls).toHaveLength(MAX_SITEMAP_URLS);
  });

  it("skips entries with no usable slug (default urlFor) rather than emitting duplicates", async () => {
    const services = stubServices({
      posts: [[{ slug: "a" }, {}, { slug: "  " }, { slug: "b" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/posts/a",
      "https://x.com/posts/b",
    ]);
  });

  it("lets a custom urlFor exclude an entry by returning null", async () => {
    const services = stubServices({
      posts: [[{ slug: "keep" }, { slug: "drop" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
      urlFor: entry => (entry.slug === "drop" ? null : `/${entry.slug}`),
    });

    expect(urls.map(u => u.loc)).toEqual(["https://x.com/keep"]);
  });

  it("excludes entries flagged seo.noindex", async () => {
    const services = stubServices({
      posts: [
        [
          { slug: "keep" },
          { slug: "hidden", seo: { noindex: true } },
          { slug: "shown", seo: { noindex: false } },
        ],
      ],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/posts/keep",
      "https://x.com/posts/shown",
    ]);
  });

  it("honors a custom urlFor and multiple collections", async () => {
    const services = stubServices({
      posts: [[{ slug: "a" }]],
      pages: [[{ slug: "about" }]],
    });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts", "pages"],
      baseUrl: "https://x.com",
      urlFor: (entry, collection) =>
        collection === "posts" ? `/blog/${entry.slug}` : `/${entry.slug}`,
    });

    expect(urls.map(u => u.loc)).toEqual([
      "https://x.com/blog/a",
      "https://x.com/about",
    ]);
  });

  it("trims a trailing slash on baseUrl so paths never double up", async () => {
    const services = stubServices({ posts: [[{ slug: "a" }]] });

    const urls = await buildSitemapUrls(services, {
      collections: ["posts"],
      baseUrl: "https://x.com/",
    });

    expect(urls[0].loc).toBe("https://x.com/posts/a");
  });
});

describe("resolveBaseOrigin", () => {
  it("redacts credentials from the error message", () => {
    let message = "";
    try {
      resolveBaseOrigin("https://user:secret@x.com");
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/origin/i);
    expect(message).not.toContain("secret");
    expect(message).not.toContain("user:");
  });
});

describe("serializeSitemap", () => {
  it("wraps urls in a urlset and escapes the loc", () => {
    const xml = serializeSitemap([
      {
        loc: "https://x.com/a?x=1&y=2",
        lastModified: "2026-01-02T00:00:00.000Z",
      },
      { loc: "https://x.com/b" },
    ]);

    expect(xml).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    );
    // The ampersand in the query string must be escaped or the XML is invalid.
    expect(xml).toContain(
      "<loc>https://x.com/a?x=1&amp;y=2</loc><lastmod>2026-01-02T00:00:00.000Z</lastmod>"
    );
    // No lastmod element when the entry has no timestamp.
    expect(xml).toContain("<loc>https://x.com/b</loc></url>");
  });
});

describe("generateSitemap", () => {
  it("composes build + serialize into a document", async () => {
    const services = stubServices({ posts: [[{ slug: "a" }]] });

    const xml = await generateSitemap(services, {
      collections: ["posts"],
      baseUrl: "https://x.com",
    });

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain("<loc>https://x.com/posts/a</loc>");
  });
});
