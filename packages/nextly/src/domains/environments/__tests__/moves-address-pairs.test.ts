/**
 * The addresses a copy moves from the source's files to the target's, and
 * the content settings rewritten by them.
 *
 * Each case names a source that stores its files one way and a target that
 * stores them another, since a copy between two sites on the same storage
 * shape and keys moves nothing but full addresses on the source's origin.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { richText } from "../../../collections/fields/helpers";
import { rewriteContentReferences } from "../../data/references/content-references";
import {
  rewriteStoredReferences,
  type RewriteDb,
} from "../../data/references/rewrite-stored-references";
import {
  copyReferenceMap,
  rewriteSettingAddresses,
  type CopiedMedia,
  type CopyOrigins,
} from "../moves/address-pairs";

/** The exact address pairs of a copy's map. */
function addressesOf(
  media: CopiedMedia[],
  origins: CopyOrigins
): Map<string, string> {
  return new Map(copyReferenceMap(media, origins).addresses ?? []);
}

/** Media ids as each site makes them; a route names an item by one. */
const PROD_ID = "0b3f6a52-6c1e-4f7a-9a51-2d0e8c4b7a10";
const STAGING_ID = "7d2c91e4-3a58-4b0f-8e6d-5f1a2b3c4d5e";

const ORIGINS = {
  source: "https://harborcafe.com",
  target: "https://staging.harborcafe.com",
};

describe("the addresses a copy moves", () => {
  it("moves a file the source keeps at a path, and its full address on the source's site", () => {
    const pairs = addressesOf(
      [
        {
          source: { url: "/uploads/logo.png" },
          target: { url: "https://cdn.example/staging/logo-1.png" },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "/uploads/logo.png": "https://cdn.example/staging/logo-1.png",
      "https://harborcafe.com/uploads/logo.png":
        "https://cdn.example/staging/logo-1.png",
    });
  });

  it("answers a full address with a full one on the target's site, and a path as the target's record holds it", () => {
    const pairs = addressesOf(
      [
        {
          source: { url: "https://bucket.example/prod/logo.png" },
          target: { url: "/uploads/logo.png" },
        },
        {
          source: { url: "/uploads/photo.jpg" },
          target: { url: "/uploads/photo-2.jpg" },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "https://bucket.example/prod/logo.png":
        "https://staging.harborcafe.com/uploads/logo.png",
      "/uploads/photo.jpg": "/uploads/photo-2.jpg",
      "https://harborcafe.com/uploads/photo.jpg":
        "https://staging.harborcafe.com/uploads/photo-2.jpg",
    });
  });

  it("moves each thumbnail to the target's, or to the target's original where it has none yet", () => {
    const pairs = addressesOf(
      [
        {
          source: {
            url: "https://bucket.example/a.png",
            thumbnailUrl: "https://bucket.example/a-thumb.png",
            thumbnail96Url: "https://bucket.example/a-96.png",
            thumbnail320Url: null,
          },
          target: {
            url: "https://cdn.example/a.png",
            thumbnailUrl: "https://cdn.example/a-thumb.png",
          },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "https://bucket.example/a.png": "https://cdn.example/a.png",
      "https://bucket.example/a-thumb.png": "https://cdn.example/a-thumb.png",
      "https://bucket.example/a-96.png": "https://cdn.example/a.png",
    });
  });

  it("moves the item's own route address on the source's site to the target's item", () => {
    const pairs = addressesOf(
      [
        {
          source: { id: PROD_ID, url: "/uploads/a.png" },
          target: { id: STAGING_ID, url: "/uploads/a.png" },
        },
      ],
      ORIGINS
    );
    expect(pairs.get(`https://harborcafe.com/api/media/${PROD_ID}/raw`)).toBe(
      `https://staging.harborcafe.com/api/media/${STAGING_ID}/raw`
    );
    // The same path on both sites stays as it is: nothing moves it.
    expect(pairs.has("/uploads/a.png")).toBe(false);
    expect(pairs.get("https://harborcafe.com/uploads/a.png")).toBe(
      "https://staging.harborcafe.com/uploads/a.png"
    );
  });

  it("pairs the two sites and each copied item's id, beside the addresses", () => {
    const map = copyReferenceMap(
      [
        {
          source: { id: PROD_ID, url: "/uploads/a.png" },
          target: { id: STAGING_ID, url: "/uploads/a.png" },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(map.origins ?? [])).toEqual({
      "https://harborcafe.com": "https://staging.harborcafe.com",
    });
    expect(Object.fromEntries(map.ids?.get("media") ?? [])).toEqual({
      [PROD_ID]: STAGING_ID,
    });
    // Without both sites' addresses there is no site to move.
    expect(
      copyReferenceMap([], { source: ORIGINS.source, target: null }).origins
    ).toBeUndefined();
  });

  it("moves any address on the source's site in content, a route asked with a version among them, and leaves a page link and another site's file", () => {
    const map = copyReferenceMap(
      [
        {
          source: { id: PROD_ID, url: "/uploads/a.png" },
          target: { id: STAGING_ID, url: "https://cdn.example/a.png" },
        },
      ],
      ORIGINS
    );
    const body = (srcs: string[], link: string) => ({
      root: {
        type: "root",
        children: [
          ...srcs.map(src => ({ type: "image", src })),
          { type: "link", url: link, children: [] },
        ],
      },
    });
    const stored = {
      body: body(
        [
          `https://harborcafe.com/api/media/${PROD_ID}/raw?v=3f2a`,
          `https://harborcafe.com/api/media/${PROD_ID}/copy/320?v=3f2a`,
          "https://harborcafe.com/uploads/a.png",
          `https://elsewhere.example/api/media/${PROD_ID}/raw?v=3f2a`,
          // Another site whose address only begins like the source's.
          "https://harborcafe.com.evil.example/uploads/a.png",
        ],
        "https://harborcafe.com/blog/hello"
      ),
    };
    expect(
      rewriteContentReferences([richText({ name: "body" })], stored, map)
    ).toEqual({
      body: body(
        [
          `https://staging.harborcafe.com/api/media/${STAGING_ID}/raw?v=3f2a`,
          `https://staging.harborcafe.com/api/media/${STAGING_ID}/copy/320?v=3f2a`,
          "https://cdn.example/a.png",
          `https://elsewhere.example/api/media/${PROD_ID}/raw?v=3f2a`,
          "https://harborcafe.com.evil.example/uploads/a.png",
        ],
        "https://harborcafe.com/blog/hello"
      ),
    });
  });

  it("moves a rich-text link to a file on the source's site, a route asked with a version among them, and leaves a link to a page there", () => {
    const map = copyReferenceMap(
      [
        {
          source: { id: PROD_ID, url: "/uploads/menu.pdf" },
          target: { id: STAGING_ID, url: "https://cdn.example/menu.pdf" },
        },
      ],
      ORIGINS
    );
    const links = (urls: string[]) => ({
      body: {
        root: {
          type: "root",
          children: urls.map(url => ({ type: "link", url, children: [] })),
        },
      },
    });
    expect(
      rewriteContentReferences(
        [richText({ name: "body" })],
        links([
          `https://harborcafe.com/api/media/${PROD_ID}/raw?v=3f2a`,
          "https://harborcafe.com/uploads/menu.pdf",
          "https://harborcafe.com/menu",
        ]),
        map
      )
    ).toEqual(
      links([
        `https://staging.harborcafe.com/api/media/${STAGING_ID}/raw?v=3f2a`,
        "https://cdn.example/menu.pdf",
        "https://harborcafe.com/menu",
      ])
    );
  });

  it("moves an item's route to its new id when both sites answer at one origin", () => {
    const local = "http://localhost:3000";
    const map = copyReferenceMap(
      [
        {
          source: { id: PROD_ID, url: "/uploads/a.png" },
          target: { id: STAGING_ID, url: "/uploads/a.png" },
        },
      ],
      { source: local, target: local }
    );
    const stored = {
      body: {
        root: {
          type: "root",
          children: [
            { type: "image", src: `${local}/api/media/${PROD_ID}/raw?v=2` },
            { type: "image", src: `${local}/uploads/a.png` },
          ],
        },
      },
    };
    expect(
      rewriteContentReferences([richText({ name: "body" })], stored, map)
    ).toEqual({
      body: {
        root: {
          type: "root",
          children: [
            { type: "image", src: `${local}/api/media/${STAGING_ID}/raw?v=2` },
            { type: "image", src: `${local}/uploads/a.png` },
          ],
        },
      },
    });
  });

  it("moves a file's address asked with a query or a fragment, keeping them, and keeps an odd path on its site", () => {
    const map = copyReferenceMap(
      [
        {
          source: { id: PROD_ID, url: "/uploads/menu.pdf" },
          target: { id: STAGING_ID, url: "https://cdn.example/menu.pdf" },
        },
      ],
      ORIGINS
    );
    const stored = {
      body: {
        root: {
          type: "root",
          children: [
            { type: "image", src: "/uploads/menu.pdf?download=1" },
            { type: "image", src: "https://harborcafe.com//uploads/logo.png" },
            {
              type: "link",
              url: "https://harborcafe.com/uploads/menu.pdf#page=2",
              children: [],
            },
          ],
        },
      },
    };
    expect(
      rewriteContentReferences([richText({ name: "body" })], stored, map)
    ).toEqual({
      body: {
        root: {
          type: "root",
          children: [
            { type: "image", src: "https://cdn.example/menu.pdf?download=1" },
            // Still a path on the target's site, never another host.
            {
              type: "image",
              src: "https://staging.harborcafe.com//uploads/logo.png",
            },
            {
              type: "link",
              url: "https://cdn.example/menu.pdf#page=2",
              children: [],
            },
          ],
        },
      },
    });
    // On one origin, an odd path nothing moves is kept as it is.
    const local = copyReferenceMap([], {
      source: "https://example.com",
      target: "https://example.com",
    });
    const odd = {
      body: {
        root: {
          type: "root",
          children: [
            { type: "image", src: "https://example.com//uploads/logo.png" },
          ],
        },
      },
    };
    expect(
      rewriteContentReferences([richText({ name: "body" })], odd, local)
    ).toEqual(odd);
  });

  it("moves a stored address that carries its own query, asked with a fragment", () => {
    const map = copyReferenceMap(
      [
        {
          source: { url: "https://blob.example/prod/icons.svg?download=1" },
          target: { url: "https://cdn.example/icons.svg?download=1" },
        },
      ],
      ORIGINS
    );
    const stored = {
      body: {
        root: {
          type: "root",
          children: [
            {
              type: "image",
              src: "https://blob.example/prod/icons.svg?download=1#star",
            },
          ],
        },
      },
    };
    expect(
      rewriteContentReferences([richText({ name: "body" })], stored, map)
    ).toEqual({
      body: {
        root: {
          type: "root",
          children: [
            {
              type: "image",
              src: "https://cdn.example/icons.svg?download=1#star",
            },
          ],
        },
      },
    });
  });

  it("joins an address's own query to the one the target's address carries", () => {
    const map = copyReferenceMap(
      [
        {
          source: { url: "/uploads/icons.svg" },
          target: { url: "https://blob.example/icons.svg?download=1" },
        },
      ],
      { source: null, target: null }
    );
    const stored = {
      body: {
        root: {
          type: "root",
          children: [{ type: "image", src: "/uploads/icons.svg?v=123#star" }],
        },
      },
    };
    expect(
      rewriteContentReferences([richText({ name: "body" })], stored, map)
    ).toEqual({
      body: {
        root: {
          type: "root",
          children: [
            {
              type: "image",
              src: "https://blob.example/icons.svg?download=1&v=123#star",
            },
          ],
        },
      },
    });
  });

  it("refuses to rewrite when one of the target's own media records is on the source's site", async () => {
    const map = copyReferenceMap(
      [{ source: { url: "/uploads/a.png" }, target: { url: "/media/a.png" } }],
      ORIGINS
    );
    /** A database holding one media record at `url`, and nothing else. */
    const holding = (url: string) =>
      ({
        select: (
          table: string,
          options: {
            where?: {
              and?: { column?: string; op?: string; value?: unknown }[];
              or?: { column?: string; op?: string; value?: unknown }[];
            };
            offset?: number;
          } = {}
        ) => {
          if (table !== "media" || (options.offset ?? 0) > 0) {
            return Promise.resolve([]);
          }
          const rows = [{ id: "m-own", url }];
          // The loose check asks for a moved site's addresses by its prefix,
          // among other patterns; this record is found by its own.
          const prefixes = (options.where?.or ?? [])
            .filter(c => c.op === "LIKE" && /^[^%]+%$/.test(String(c.value)))
            .map(c => String(c.value).replace(/%$/, ""));
          if (prefixes.length > 0) {
            return Promise.resolve(
              rows.filter(row => prefixes.some(p => row.url.startsWith(p)))
            );
          }
          const [condition] = options.where?.and ?? [];
          if (condition?.op === "IN") {
            return Promise.resolve(
              rows.filter(row =>
                (condition.value as string[]).includes(row.url)
              )
            );
          }
          return Promise.resolve([]);
        },
        update: () => Promise.resolve([]),
      }) as unknown as RewriteDb;
    const rewrite = (url: string) =>
      rewriteStoredReferences(
        {
          db: holding(url),
          site: { collections: [], singles: [], fieldGroups: [] },
          maxParamsPerQuery: 100,
        },
        map
      );
    let refusal: unknown;
    try {
      await rewrite("https://harborcafe.com/uploads/target-owned.png");
    } catch (error) {
      refusal = error;
    }
    expect(NextlyError.isCode(refusal, "CONFLICT")).toBe(true);
    // The control: a record of the target's on another site stops nothing.
    await expect(
      rewrite("https://elsewhere.example/uploads/target-owned.png")
    ).resolves.toEqual({ changedRows: {} });
  });

  it("pairs only what the records hold when neither site's address is known", () => {
    const pairs = addressesOf(
      [
        {
          source: { id: "m1", url: "/uploads/a.png" },
          target: { id: "m2", url: "/media/a.png" },
        },
      ],
      { source: null, target: null }
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "/uploads/a.png": "/media/a.png",
    });
  });

  it("keeps the first answer for an address two records hold", () => {
    const pairs = addressesOf(
      [
        { source: { url: "/uploads/a.png" }, target: { url: "/m/a.png" } },
        { source: { url: "/uploads/a.png" }, target: { url: "/m/a-1.png" } },
      ],
      { source: null, target: null }
    );
    expect(pairs.get("/uploads/a.png")).toBe("/m/a.png");
  });

  it("refuses a site address that is not a full web address", () => {
    for (const source of ["harborcafe.com", "ftp://harborcafe.com"]) {
      let refusal: unknown;
      try {
        addressesOf([], { source, target: null });
      } catch (error) {
        refusal = error;
      }
      expect(NextlyError.isCode(refusal, "INVALID_INPUT"), source).toBe(true);
    }
  });
});

describe("content settings rewritten by a copy's addresses", () => {
  const map = copyReferenceMap(
    [
      {
        source: { id: PROD_ID, url: "/uploads/logo.png" },
        target: {
          id: STAGING_ID,
          url: "https://cdn.example/staging/logo.png",
        },
      },
    ],
    ORIGINS
  );

  it("move a value that is exactly a moved address, and one under src or url in JSON", () => {
    const blocks = {
      formatVersion: 1,
      nodes: [{ id: "n1", type: "image", props: { src: "/uploads/logo.png" } }],
    };
    const rewritten = rewriteSettingAddresses(
      {
        site_settings: [
          {
            id: "default",
            application_name: "Harbor Café",
            logo_url: "https://harborcafe.com/uploads/logo.png",
          },
        ],
        email_templates: [
          { id: "t1", blocks },
          // SQLite hands JSON back as text, which stays text.
          { id: "t2", blocks: JSON.stringify(blocks) },
        ],
      },
      map
    );
    const moved = {
      ...blocks,
      nodes: [
        {
          id: "n1",
          type: "image",
          props: { src: "https://cdn.example/staging/logo.png" },
        },
      ],
    };
    expect(rewritten).toEqual({
      site_settings: [
        {
          id: "default",
          application_name: "Harbor Café",
          logo_url: "https://cdn.example/staging/logo.png",
        },
      ],
      email_templates: [
        { id: "t1", blocks: moved },
        { id: "t2", blocks: JSON.stringify(moved) },
      ],
    });
  });

  it("move a logo given as the item's route on the source's site, asked with a version", () => {
    expect(
      rewriteSettingAddresses(
        {
          site_settings: [
            {
              id: "default",
              logo_url: `https://harborcafe.com/api/media/${PROD_ID}/raw?v=9c1d`,
            },
          ],
        },
        map
      )
    ).toEqual({
      site_settings: [
        {
          id: "default",
          logo_url: `https://staging.harborcafe.com/api/media/${STAGING_ID}/raw?v=9c1d`,
        },
      ],
    });
  });

  it("keep every other value, a moved address written inside other text among them", () => {
    const rows = {
      site_settings: [
        {
          id: "default",
          application_name: "Our logo: https://harborcafe.com/uploads/logo.png",
          logo_url: "https://elsewhere.example/logo.png",
          custom_sidebar_groups: '[{"slug":"blog","url":"/admin/blog"}]',
        },
      ],
    };
    expect(rewriteSettingAddresses(rows, map)).toEqual(rows);
  });
});
