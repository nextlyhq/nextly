/**
 * An image upload stores the original, its 480 px thumbnail and the two
 * admin thumbnails (96 and 320 px), and nothing else; a moved focus point
 * stores nothing; and image sizes stored before they were removed are left
 * exactly as they were.
 *
 * Image sizes are no longer cut at upload, or again when the focus point
 * moves. On a database from before then, a size defined at that time is
 * still a row in `image_sizes`, which a service that still cut sizes would
 * find and act on, so every case starts on such a database, with one. What each adapter stored is read from the storage itself: a real
 * folder for local disk, and for S3, Vercel Blob and a custom storage that
 * chooses every key itself (`own-keys`) a stand-in that stores and names
 * files exactly as those adapters do.
 *
 * Run against every dialect the process is configured for: the rows the
 * upload writes, the focus point it saves and the stored sizes it must leave
 * alone are each a column read back from the database.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  addRetiredImageSizes,
  retiredSizesOn,
  runOn,
  setRetiredSizes,
} from "../../../__tests__/helpers/retired-image-sizes";
import { LocalStorageAdapter } from "../../../storage/adapters/local-adapter";
import { Bucket } from "../../../storage/__tests__/stand-in-bucket";
import { getMediaStorage } from "../../../storage/storage";
import type { IStorageAdapter } from "../../../storage/types";

/** A wide image, so a thumbnail cropped to a square would show. */
const wideImage = () =>
  sharp({
    create: { width: 1200, height: 300, channels: 3, background: "#47a" },
  })
    .png()
    .toBuffer();

/** Every file under a local uploads folder, by its path there. */
async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter(entry => entry.isFile() && entry.name !== ".gitignore")
    .map(entry =>
      path
        .relative(folder, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/")
    );
}

/**
 * The four files an upload of `wide.png` stores, each found by its stored
 * name: the original, the 480 px thumbnail and the two admin thumbnails.
 * Fails unless `files` is exactly those four, so a stray file, a missing one
 * or one stored twice each fail it.
 */
function uploadFilesIn(files: string[]): {
  original: string;
  thumbnail: string;
  thumbnail96: string;
  thumbnail320: string;
} {
  const one = (pattern: RegExp, what: string): string => {
    const found = files.filter(file => pattern.test(file));
    expect(found, what).toHaveLength(1);
    return found[0]!;
  };
  const named = {
    original: one(/-wide\.png$/, "the original"),
    thumbnail: one(/-thumb_wide\.png$/, "the 480 px thumbnail"),
    thumbnail96: one(/-thumb_96_wide\.webp$/, "the 96 px admin thumbnail"),
    thumbnail320: one(/-thumb_320_wide\.webp$/, "the 320 px admin thumbnail"),
  };
  expect(files, "nothing else").toHaveLength(4);
  return named;
}

/** Routes the media collection's files to `adapter`. */
function storeMediaIn(
  adapter: IStorageAdapter,
  type: "local" | "s3" | "vercel-blob"
): void {
  getMediaStorage().registerPlugin({
    name: `upload-test-${type}`,
    type,
    collections: { media: true },
    adapter,
  });
}

/** The media row as stored, straight from the table. */
async function storedRow(
  t: TestNextly,
  id: string
): Promise<Record<string, unknown> | undefined> {
  const rows = (await t.adapter.select("media", {
    where: { and: [{ column: "id", op: "=", value: id }] },
  })) as Array<Record<string, unknown>>;
  return rows[0];
}

/** An item's retired `sizes`, read from the column the definitions no longer name. */
function sizesOf(t: TestNextly, id: string): Promise<unknown> {
  return retiredSizesOn(t.adapter.getDrizzle(), t.adapter.dialect, id);
}

describe.each(getConfiguredTestDialects())(
  "an image's stored files (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let uploads: string;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
      });
      // A database from before image sizes were removed: the retired column,
      // and a size definition a service that still cut them would find.
      await addRetiredImageSizes(t.adapter.dialect, statement =>
        t.adapter.executeQuery(statement)
      );
    });

    afterAll(async () => {
      await t?.destroy();
    });

    afterEach(async () => {
      if (uploads) await rm(uploads, { recursive: true, force: true });
    });

    async function onLocalDisk(): Promise<void> {
      uploads = await mkdtemp(path.join(tmpdir(), "nextly-upload-files-"));
      storeMediaIn(
        new LocalStorageAdapter({ basePath: uploads, baseUrl: "/uploads" }),
        "local"
      );
    }

    async function upload(): Promise<{ id: string; item: object }> {
      const file = await wideImage();
      const item = await t.nextly.media.upload({
        file: {
          data: file,
          name: "wide.png",
          mimetype: "image/png",
          size: file.length,
        },
      });
      return { id: item.id, item };
    }

    it("stores the original and three fitted thumbnails on local disk, and no sizes", async () => {
      await onLocalDisk();

      const { id, item } = await upload();

      const stored = uploadFilesIn(await filesIn(uploads));
      // The whole wide image, fitted inside each square: never a square crop.
      const drawn = async (file: string): Promise<unknown[]> => {
        const { width, height } = await sharp(
          await readFile(path.join(uploads, file))
        ).metadata();
        return [width, height];
      };
      expect(await drawn(stored.thumbnail)).toEqual([480, 120]);
      expect(await drawn(stored.thumbnail96)).toEqual([96, 24]);
      expect(await drawn(stored.thumbnail320)).toEqual([320, 80]);
      expect(await sizesOf(t, id)).toBeNull();
      expect("sizes" in item).toBe(false);
    });

    it.each(["s3", "vercel-blob", "own-keys"] as const)(
      "stores the original and three thumbnails on %s, each one the record names, and no sizes",
      async scheme => {
        const bucket = new Bucket(scheme);
        storeMediaIn(bucket, bucket.pluginType);

        const { id } = await upload();

        // A storage may name every file itself (`own-keys`), so the files are
        // matched to the record by address: each stored file is one the record
        // names, and the record names four different files.
        const row = await storedRow(t, id);
        const recorded = [
          row?.url,
          row?.thumbnailUrl,
          row?.thumbnail96Url,
          row?.thumbnail320Url,
        ];
        expect(new Set(recorded).size).toBe(4);
        for (const address of recorded) {
          expect(typeof address).toBe("string");
        }
        expect(
          [...bucket.files.keys()].map(key => bucket.getPublicUrl(key)).sort()
        ).toEqual((recorded as string[]).sort());
        expect(await sizesOf(t, id)).toBeNull();
      }
    );

    it("saves a moved focus point and stores no file", async () => {
      await onLocalDisk();
      const { id } = await upload();
      const before = (await filesIn(uploads)).sort();

      await t.nextly.media.update({ id, data: { focalX: 20, focalY: 70 } });

      expect((await filesIn(uploads)).sort()).toEqual(before);
      const row = await storedRow(t, id);
      expect([row?.focalX, row?.focalY]).toEqual([20, 70]);
      expect(await sizesOf(t, id)).toBeNull();
    });

    it("leaves an earlier item's stored sizes, their files and the size definitions as they were", async () => {
      await onLocalDisk();
      const { id } = await upload();
      // The item as an upload before image sizes were removed left it: a
      // size file of its own, named in the row's `sizes`.
      const card = await getMediaStorage().upload(Buffer.from("card"), {
        filename: "wide-card.webp",
        mimeType: "image/webp",
        collection: "media",
      });
      const earlier = {
        card: { url: card.url, path: card.path, width: 400, height: 300 },
      };
      await runOn(
        t.adapter.getDrizzle(),
        t.adapter.dialect,
        setRetiredSizes(id, JSON.stringify(earlier))
      );
      const before = (await filesIn(uploads)).sort();
      expect(before).toContain(card.path);

      await t.nextly.media.update({ id, data: { focalX: 10, altText: "Sea" } });
      await upload();
      const read = await t.nextly.media.findByID({ id });

      expect(await sizesOf(t, id)).toEqual(earlier);
      const after = await filesIn(uploads);
      for (const file of before) expect(after).toContain(file);
      // The upload in between added its own four files and nothing else.
      uploadFilesIn(after.filter(file => !before.includes(file)));
      const definitions = await t.adapter.executeQuery(
        "SELECT id FROM image_sizes"
      );
      expect(definitions).toHaveLength(1);
      // Stored, and still not offered.
      expect(read?.altText).toBe("Sea");
      expect("sizes" in (read as object)).toBe(false);
    });
  }
);
