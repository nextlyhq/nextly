/**
 * An item's own file at the media route's address, `/api/media/<id>/raw`,
 * for every type, end to end: served to exactly whoever may read the item,
 * a visitor on a new site among them, with the headers its `/uploads/...`
 * address answers with, and whichever storage keeps it.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PUBLIC_ROLE_SLUG } from "../../domains/auth/services/public-role";
import { container } from "../../di/container";
import {
  copyVersionOf,
  mediaRawAddress,
} from "../../domains/media/copies/copy-rules";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../revalidation/types";
import {
  pdfDocument,
  WOFF2_HEADER,
} from "../../services/upload-validation/__tests__/format-fixtures";
import { Bucket } from "../../storage/__tests__/stand-in-bucket";
import { getMediaStorage } from "../../storage/storage";
import type { IStorageAdapter, StorageType } from "../../storage/types";
import { createMediaHandlers } from "../media-handlers";
import { createUploadsHandlers } from "../uploads";

const ORIGIN = "http://localhost";

const ICON = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>'
);

const SVG_POLICY =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

/** A GET of an item's raw address, signed out, on the public or the admin mount. */
function getRaw(
  id: string,
  options: { gated?: boolean; query?: string; headers?: HeadersInit } = {}
): Promise<Response> {
  const base = options.gated ? "/admin/api/media" : "/api/media";
  return createMediaHandlers({ requireAuth: options.gated ?? false }).GET(
    new Request(`${ORIGIN}${base}/${id}/raw${options.query ?? ""}`, {
      headers: { origin: ORIGIN, ...options.headers },
    }),
    { params: Promise.resolve({ path: [id, "raw"] }) }
  );
}

/** A GET of a stored file's `/uploads/...` address. */
function getUploads(url: string): Promise<Response> {
  return createUploadsHandlers().GET(new Request(`${ORIGIN}${url}`));
}

/** Routes the media collection's files to `adapter`. */
function storeMediaIn(adapter: IStorageAdapter, type: StorageType): void {
  getMediaStorage().registerPlugin({
    name: `raw-test-${type}`,
    type,
    collections: { media: true },
    adapter,
  });
}

describe.each(getConfiguredTestDialects())(
  "an item's own file at its raw address (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let publicId: string;
    let local: IStorageAdapter;

    /** Sets the Public role's permissions to exactly `slugs`. */
    async function setPublic(slugs: string[]): Promise<void> {
      const ids = (await t.nextly.permissions.find({ limit: 1000 })).items
        .filter(permission => slugs.includes(permission.slug))
        .map(permission => String(permission.id));
      await t.nextly.roles.setPermissions({
        roleId: publicId,
        permissionIds: ids,
      });
    }

    async function publicHolds(): Promise<string[]> {
      return (await t.nextly.roles.getPermissions({ id: publicId })).map(
        permission => permission.slug
      );
    }

    function uploadIcon(name = "arrow.svg") {
      return t.nextly.media.upload({
        file: {
          data: ICON,
          name,
          mimetype: "image/svg+xml",
          size: ICON.length,
        },
      });
    }

    async function uploadPng(name = "dot.png") {
      const data = await sharp({
        create: { width: 4, height: 4, channels: 3, background: "#123456" },
      })
        .png()
        .toBuffer();
      return {
        data,
        item: await t.nextly.media.upload({
          file: { data, name, mimetype: "image/png", size: data.length },
        }),
      };
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        // A new site's boot: the Public role and its grants, as seeded.
        seedPublic: true,
      });
      const publicRole = (await t.nextly.roles.find({ limit: 100 })).items.find(
        found => found.slug === PUBLIC_ROLE_SLUG
      );
      if (!publicRole) throw new Error("boot seeding made no Public role");
      publicId = String(publicRole.id);
      local = getMediaStorage().getAdapterForCollection("media");
    });

    afterEach(() => {
      // Each test starts on the local disk the site starts on.
      storeMediaIn(local, "local");
    });

    afterAll(async () => {
      await t?.destroy();
    });

    describe("on a new site, to a signed-out visitor", () => {
      it("the Public role reads media, as boot seeding grants it", async () => {
        expect(await publicHolds()).toContain("read-media");
      });

      it("serves an SVG, with the headers its /uploads address has", async () => {
        const item = await uploadIcon();
        const raw = await getRaw(item.id);
        const uploads = await getUploads(item.url);

        expect(raw.status).toBe(200);
        expect(uploads.status).toBe(200);
        expect(raw.headers.get("content-type")).toBe("image/svg+xml");
        expect(await raw.text()).toBe(await uploads.text());
        // Opened directly, the file runs nothing and loads nothing, at either
        // address, and both say so in the same words.
        expect(raw.headers.get("content-security-policy")).toBe(SVG_POLICY);
        expect(raw.headers.get("x-content-type-options")).toBe("nosniff");
        expect(raw.headers.get("content-disposition")).toBeNull();
        for (const name of [
          "content-security-policy",
          "x-content-type-options",
          "content-type",
          "content-disposition",
          "etag",
        ]) {
          expect(raw.headers.get(name)).toBe(uploads.headers.get(name));
        }
      });

      it("serves a GIF, which gets no resized copies, as itself", async () => {
        const data = await sharp({
          create: { width: 4, height: 4, channels: 3, background: "#654321" },
        })
          .gif()
          .toBuffer();
        const item = await t.nextly.media.upload({
          file: {
            data,
            name: "spin.gif",
            mimetype: "image/gif",
            size: data.length,
          },
        });
        const gif = await getRaw(item.id);
        expect(gif.status).toBe(200);
        expect(gif.headers.get("content-type")).toBe("image/gif");
        expect(gif.headers.get("x-content-type-options")).toBe("nosniff");
        expect(Buffer.from(await gif.arrayBuffer()).equals(data)).toBe(true);
      });

      it("serves a PNG, and a PDF, each as its own type", async () => {
        const { data, item } = await uploadPng();
        const png = await getRaw(item.id);
        expect(png.status).toBe(200);
        expect(png.headers.get("content-type")).toBe("image/png");
        expect(png.headers.get("content-security-policy")).toBeNull();
        expect(Buffer.from(await png.arrayBuffer()).equals(data)).toBe(true);

        const pdf = pdfDocument("raw");
        const doc = await t.nextly.media.upload({
          file: {
            data: pdf,
            name: "sheet.pdf",
            mimetype: "application/pdf",
            size: pdf.length,
          },
        });
        const answer = await getRaw(doc.id);
        expect(answer.status).toBe(200);
        expect(answer.headers.get("content-type")).toBe("application/pdf");
      });

      it("serves the admin mount's raw address to a visitor too, kept privately", async () => {
        const item = await uploadIcon("gated.svg");
        const raw = await getRaw(item.id, { gated: true });
        expect(raw.status).toBe(200);
        expect(raw.headers.get("cache-control")).toBe("private, no-cache");
      });
    });

    describe("caching", () => {
      it("revalidates the bare address, which outlives a replaced file", async () => {
        const item = await uploadIcon("cached.svg");
        const raw = await getRaw(item.id);
        expect(raw.headers.get("cache-control")).toBe("public, no-cache");

        const again = await getRaw(item.id, {
          headers: { "if-none-match": raw.headers.get("etag") ?? "" },
        });
        expect(again.status).toBe(304);
      });

      it("keeps an address carrying the current version for a year, and only that one", async () => {
        const item = await uploadIcon("versioned.svg");
        const stored = await t.getService("mediaService").findById(item.id, {});
        const current = await getRaw(item.id, {
          query: `?v=${copyVersionOf(stored.filename)}`,
        });
        expect(current.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable"
        );
        const stale = await getRaw(item.id, { query: "?v=000000000000" });
        expect(stale.headers.get("cache-control")).toBe("public, no-cache");
      });
    });

    describe("a replaced font", () => {
      /** A font's bytes, told apart by what follows the header. */
      const fontBytes = (mark: string) =>
        Buffer.concat([WOFF2_HEADER, Buffer.from(mark, "ascii")]);

      it("gets a new address and validator, even under the same name, and expires the media tags", async () => {
        const first = fontBytes("first");
        const uploaded = await t.nextly.media.upload({
          file: {
            data: first,
            name: "acme.woff2",
            mimetype: "font/woff2",
            size: first.length,
          },
        });
        const media = t.getService("mediaService");
        const before = await media.findById(uploaded.id, {});
        const oldAddress = mediaRawAddress(before);
        const oldQuery = oldAddress.slice(oldAddress.indexOf("?"));
        const kept = await getRaw(uploaded.id, { query: oldQuery });
        expect(kept.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable"
        );
        const oldTag = kept.headers.get("etag") ?? "";

        // What the replace expires, recorded as the Next adapter would be.
        const flushed: RevalidationIntent[] = [];
        const recording: CacheRevalidator = {
          flush: intents => void flushed.push(...intents),
        };
        container.register<CacheRevalidator>(
          "cacheRevalidator",
          () => recording
        );
        const second = fontBytes("second");
        await media.replaceFile(
          uploaded.id,
          {
            buffer: second,
            filename: "acme.woff2",
            mimeType: "font/woff2",
            size: second.length,
          },
          {}
        );

        const after = await media.findById(uploaded.id, {});
        // The same name, stored under a new key: a new version.
        expect(after.filename).not.toBe(before.filename);
        const newAddress = mediaRawAddress(after);
        expect(newAddress).not.toBe(oldAddress);
        // A page keeping the font's address is kept under these, so the
        // replace draws it again with the new address.
        expect(flushed.flatMap(intent => intent.tags)).toEqual(
          expect.arrayContaining([
            "nextly:media",
            `nextly:media:id:${uploaded.id}`,
          ])
        );

        // The old version's address is no longer kept; the new one is.
        const stale = await getRaw(uploaded.id, { query: oldQuery });
        expect(stale.headers.get("cache-control")).toBe("public, no-cache");
        const fresh = await getRaw(uploaded.id, {
          query: newAddress.slice(newAddress.indexOf("?")),
        });
        expect(fresh.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable"
        );
        // A browser revalidating the old file is sent the new one.
        const revalidated = await getRaw(uploaded.id, {
          headers: { "if-none-match": oldTag },
        });
        expect(revalidated.status).toBe(200);
        expect(revalidated.headers.get("etag")).not.toBe(oldTag);
        expect(Buffer.from(await revalidated.arrayBuffer())).toEqual(second);
      });
    });

    describe("refused as if absent", () => {
      it("refuses a visitor every type but a font once the Public role may not read media", async () => {
        const svg = await uploadIcon("private.svg");
        const { item: png } = await uploadPng("private.png");
        const held = await publicHolds();
        await setPublic(held.filter(slug => slug !== "read-media"));
        try {
          for (const gated of [false, true]) {
            for (const id of [svg.id, png.id]) {
              const refused = await getRaw(id, { gated });
              const absent = await getRaw(
                "00000000-0000-4000-8000-000000000000",
                { gated }
              );
              // The same answer an item that is not there gets, so the route
              // says nothing about what exists.
              expect(refused.status).toBe(404);
              expect(absent.status).toBe(404);
              const { requestId: _a, ...one } = (
                (await refused.json()) as { error: Record<string, unknown> }
              ).error;
              const { requestId: _b, ...other } = (
                (await absent.json()) as { error: Record<string, unknown> }
              ).error;
              expect(one).toEqual(other);
            }
          }
        } finally {
          await setPublic(held);
        }
      });
    });

    // `own-keys` stands for a custom storage whose keys carry no name or
    // extension, where the stored row's type decides how a file is served.
    describe.each(["s3", "vercel-blob", "own-keys"] as const)(
      "in cloud storage (%s)",
      scheme => {
        it("reads an SVG through, with the same headers as on local disk", async () => {
          const bucket = new Bucket(scheme);
          storeMediaIn(bucket, bucket.pluginType);
          const item = await uploadIcon("cloud.svg");
          const raw = await getRaw(item.id);
          expect(raw.status).toBe(200);
          expect(raw.headers.get("content-type")).toBe("image/svg+xml");
          expect(raw.headers.get("content-security-policy")).toBe(SVG_POLICY);
          expect(raw.headers.get("x-content-type-options")).toBe("nosniff");
          // The sanitized file the bucket keeps, byte for byte.
          const stored = await t
            .getService("mediaService")
            .findById(item.id, {});
          expect(await raw.text()).toBe(
            bucket.files.get(stored.filename)?.toString()
          );

          const again = await getRaw(item.id, {
            headers: { "if-none-match": raw.headers.get("etag") ?? "" },
          });
          expect(again.status).toBe(304);
        });

        it("sends any other type to the item's own address on its host", async () => {
          const bucket = new Bucket(scheme);
          storeMediaIn(bucket, bucket.pluginType);
          const { item } = await uploadPng("cloud.png");
          const raw = await getRaw(item.id);
          expect(raw.status).toBe(302);
          expect(raw.headers.get("location")).toBe(item.url);
        });
      }
    );
  }
);
