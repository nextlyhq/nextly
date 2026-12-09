/**
 * The address a page's self-hosted font is loaded from names the font file's
 * current version, so replacing the file in the media library changes the
 * address and no browser or CDN keeps the old file under it.
 *
 * Driven through `createBlocksPage`, because the property is about what a
 * published page draws: the stored face keeps its bare `/api/media/<id>/raw`
 * address, and the version is the route's to add as it reads the site style.
 */
import { createHash } from "node:crypto";

import type { BlockDocument, SiteSheetInput } from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const watched = vi.hoisted(() => ({
  reads: [] as { keyParts: string[]; tags?: string[] }[],
  routes: [] as { tags?: string[] }[],
  // When set, a cached read is answered from what it kept under the same key
  // until a tag it carries expires, as Next's cache answers it.
  store: null as Map<string, { value: unknown; tags: string[] }> | null,
}));

// The real cache and route still run; what they are asked is recorded.
vi.mock("nextly/runtime", async importActual => {
  const actual = await importActual<typeof import("nextly/runtime")>();
  return {
    ...actual,
    cachedFind: vi.fn(
      (
        reader: () => Promise<unknown>,
        options: Parameters<typeof actual.cachedFind>[1]
      ) => {
        watched.reads.push(options);
        const store = watched.store;
        if (store === null) return actual.cachedFind(reader, options);
        const key = JSON.stringify(options.keyParts);
        const kept = store.get(key);
        if (kept !== undefined) return Promise.resolve(kept.value);
        return reader().then(value => {
          store.set(key, { value, tags: [...(options.tags ?? [])] });
          return value;
        });
      }
    ),
    createContentRoute: vi.fn((config: { tags?: string[] }) => {
      watched.routes.push(config);
      return actual.createContentRoute(
        config as Parameters<typeof actual.createContentRoute>[0]
      );
    }),
  };
});

const { throughBoundary } = await import("./__tests__/through-boundary");
const { createBlocksPage } = await import("./next");
const { withFontVersions } = await import("./next-font-versions");
type PageRendererProps = import("./page-renderer").PageRendererProps;

const FONT_ID = "0b6f2f8e-3c1d-4a6b-9f00-1a2b3c4d5e6f";
const FACE_URL = `/api/media/${FONT_ID}/raw`;

const document: BlockDocument = {
  version: 1,
  root: { id: "root", type: "core/root", props: {}, children: [] },
  nodes: [],
} as never;

beforeEach(() => {
  watched.reads.length = 0;
  watched.routes.length = 0;
  watched.store = null;
});

/** The version a stored key carries, computed apart from the product. */
function versionOf(storedKey: string): string {
  return createHash("sha256").update(storedKey).digest("hex").slice(0, 12);
}

interface Drawing {
  filename: string;
  faceUrl?: string;
  mediaCollection?: string;
  findByIDs?: (args: { ids: readonly string[] }) => Promise<unknown[]>;
}

/** A reader with one page and a media library holding the font. */
function siteReader(drawing: Drawing) {
  const row = () => ({
    id: FONT_ID,
    filename: drawing.filename,
    mimeType: "font/woff2",
    url: `/uploads/${drawing.filename}`,
  });
  const media = {
    findByID: vi.fn(async ({ id }: { id: string }) =>
      id === FONT_ID ? row() : null
    ),
    findByIDs: vi.fn(
      drawing.findByIDs ??
        (async ({ ids }: { ids: readonly string[] }) =>
          ids.includes(FONT_ID) ? [row()] : [])
    ),
  };
  return {
    media,
    reader: {
      find: vi.fn(async () => ({
        items: [{ slug: "about", content: document }],
        meta: {},
      })),
      findByID: vi.fn(async () => null),
      media,
    } as never,
  };
}

async function fontsDrawn(drawing: Drawing) {
  const { reader, media } = siteReader(drawing);
  const route = createBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: reader,
    ...(drawing.mediaCollection === undefined
      ? {}
      : { mediaCollection: drawing.mediaCollection }),
    siteStyles: {
      read: () => ({
        fonts: [
          {
            family: "Acme Sans",
            src: [{ url: drawing.faceUrl ?? FACE_URL, format: "woff2" }],
            source: { kind: "upload" },
          },
        ],
      }),
      singles: ["site-style"],
    },
  });
  const element = (await throughBoundary(
    route.ContentPage({ params: { slug: ["about"] } })
  )) as ReactElement<PageRendererProps>;
  const site = element.props.siteStyles;
  const fonts: SiteSheetInput["fonts"] =
    site === false ? undefined : site?.fonts;
  return { url: fonts?.[0]?.src[0]?.url, media };
}

describe("a page's self-hosted font address", () => {
  it("names the font file's current version", async () => {
    const { url } = await fontsDrawn({ filename: "2026/12/a1-acme.woff2" });
    expect(url).toBe(`${FACE_URL}?v=${versionOf("2026/12/a1-acme.woff2")}`);
  });

  it("changes when the font file is replaced", async () => {
    const before = await fontsDrawn({ filename: "2026/12/a1-acme.woff2" });
    const after = await fontsDrawn({ filename: "2026/12/b2-acme.woff2" });
    expect(after.url).toBe(
      `${FACE_URL}?v=${versionOf("2026/12/b2-acme.woff2")}`
    );
    expect(after.url).not.toBe(before.url);
  });

  it("replaces a version the stored address already carried", async () => {
    const { url } = await fontsDrawn({
      filename: "2026/12/b2-acme.woff2",
      faceUrl: `${FACE_URL}?v=000000000000`,
    });
    expect(url).toBe(`${FACE_URL}?v=${versionOf("2026/12/b2-acme.woff2")}`);
  });

  it("reads fonts from the media library on a route drawing images from a collection of its own", async () => {
    const { url, media } = await fontsDrawn({
      filename: "2026/12/a1-acme.woff2",
      mediaCollection: "site-images",
    });
    expect(media.findByIDs).toHaveBeenCalledWith({
      overrideAccess: true,
      ids: [FONT_ID],
    });
    expect(url).toBe(`${FACE_URL}?v=${versionOf("2026/12/a1-acme.woff2")}`);
    // The page itself expires with the library, not only the route's own.
    expect(watched.routes.at(-1)?.tags).toEqual(
      expect.arrayContaining(["nextly:media", "nextly:site-images"])
    );
  });

  it("reads the font file as trusted, where a visitor may not read the library", async () => {
    // The shared instance is checked: a read that does not ask for trust is
    // a visitor's, refused here as on a site whose Public role cannot read
    // media. The page still names the font's version.
    const { url } = await fontsDrawn({
      filename: "2026/12/a1-acme.woff2",
      findByIDs: async args => {
        if ((args as { overrideAccess?: boolean }).overrideAccess !== true) {
          throw new Error("Authentication required.");
        }
        return [
          {
            id: FONT_ID,
            filename: "2026/12/a1-acme.woff2",
            mimeType: "font/woff2",
          },
        ];
      },
    });
    expect(url).toBe(`${FACE_URL}?v=${versionOf("2026/12/a1-acme.woff2")}`);
  });

  it("draws the stored address when the file cannot be read", async () => {
    const { url } = await fontsDrawn({
      filename: "2026/12/a1-acme.woff2",
      findByIDs: async () => {
        throw new Error("database unreachable");
      },
    });
    expect(url).toBe(FACE_URL);
  });

  it("reads nothing for a face that names no media item's own file", async () => {
    const { url, media } = await fontsDrawn({
      filename: "2026/12/a1-acme.woff2",
      faceUrl: "/fonts/acme.woff2",
    });
    expect(url).toBe("/fonts/acme.woff2");
    expect(media.findByIDs).not.toHaveBeenCalled();
    expect(media.findByID).not.toHaveBeenCalled();
  });
});

describe("a public page's kept font address", () => {
  const SITE = {
    fonts: [
      {
        family: "Acme Sans",
        src: [{ url: FACE_URL, format: "woff2" }],
        source: { kind: "upload" as const },
      },
    ],
  };
  const config = { collections: ["pages"], field: "content" } as never;

  /** The address drawn for the font, read through a public route's cache. */
  async function drawn(reader: unknown): Promise<string | undefined> {
    const site = await withFontVersions(SITE, config, reader as never, {
      window: false,
    });
    return site?.fonts?.[0]?.src[0]?.url;
  }

  it("keeps the files' keys under the media library's tag and each font's own", async () => {
    await drawn(siteReader({ filename: "2026/12/a1-acme.woff2" }).reader);
    const read = watched.reads.find(options =>
      options.keyParts.includes("nextly-font-versions")
    );
    expect(read?.tags).toEqual(
      expect.arrayContaining(["nextly:media", `nextly:media:id:${FONT_ID}`])
    );
  });

  it("is drawn again with the new version once a replace expires the font's tag", async () => {
    watched.store = new Map();
    const before = await drawn(
      siteReader({ filename: "2026/12/a1-acme.woff2" }).reader
    );
    // Replaced: the library now answers the new key, but the kept read
    // still holds the old one until a tag it carries expires.
    const replaced = siteReader({ filename: "2026/12/b2-acme.woff2" }).reader;
    expect(await drawn(replaced)).toBe(before);
    // The tags a replace expires (`revalidateMedia` in nextly).
    for (const [key, entry] of watched.store) {
      if (entry.tags.includes(`nextly:media:id:${FONT_ID}`)) {
        watched.store.delete(key);
      }
    }
    expect(await drawn(replaced)).toBe(
      `${FACE_URL}?v=${versionOf("2026/12/b2-acme.woff2")}`
    );
  });
});
