/**
 * The file's fingerprint is stored, not handed out.
 *
 * A record's `sha256` is kept on the row (the control below reads it there),
 * and every read that returns stored media rows leaves it out: a document's
 * populated upload field, a Single's, and the folder service's list of files.
 * Each read selects whole rows, so a read that skipped `withoutFingerprint`
 * would hand the field out.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineSingle,
  text,
  upload,
} from "../../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { MediaFolderService } from "../../../../services/media-folder";
import { LocalStorageAdapter } from "../../../../storage/adapters/local-adapter";
import { getMediaStorage } from "../../../../storage/storage";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

/** A small PNG, different on every call. */
function png(): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: Math.floor(Math.random() * 256), g: 7, b: 9 },
    },
  })
    .png()
    .toBuffer();
}

/** The keys of a populated media value, checked to be an object. */
function keysOf(value: unknown): string[] {
  expect(value).toEqual(expect.objectContaining({ id: expect.any(String) }));
  return Object.keys(value as Record<string, unknown>);
}

describe.each(getConfiguredTestDialects())(
  "reads hand out media without its fingerprint (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let uploads: string;
    let mediaId: string;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [
          defineCollection({
            slug: "posts",
            fields: [
              text({ name: "title" }),
              upload({ name: "image", relationTo: "media" }),
            ],
          }),
        ],
        singles: [
          defineSingle({
            slug: "homepage",
            fields: [upload({ name: "image", relationTo: "media" })],
          }),
        ],
      });
      uploads = await mkdtemp(path.join(tmpdir(), "nextly-media-reads-"));
      getMediaStorage().registerPlugin({
        name: `reads-test-${randomUUID()}`,
        type: "local",
        collections: { media: true },
        adapter: new LocalStorageAdapter({
          basePath: uploads,
          baseUrl: "/uploads",
        }),
      });
      const data = await png();
      const item = await t.nextly.media.upload({
        file: {
          data,
          name: "dot.png",
          mimetype: "image/png",
          size: data.length,
        },
      });
      mediaId = item.id;
    });

    afterAll(async () => {
      await t?.destroy();
      if (uploads) await rm(uploads, { recursive: true, force: true });
    });

    it("keeps the fingerprint on the stored row", async () => {
      // The control: without it, every absence below would pass on a record
      // that simply has no fingerprint.
      const [row] = (await t.adapter.select("media", {
        where: { and: [{ column: "id", op: "=", value: mediaId }] },
      })) as Array<Record<string, unknown>>;
      expect(row?.sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it("leaves it out of a document's populated upload field", async () => {
      const created = await t.nextly.create({
        collection: "posts",
        data: { title: "With a picture", image: mediaId },
      });
      const doc = (await t.nextly.findByID({
        collection: "posts",
        id: (created.item as { id: string }).id,
        depth: 1,
      })) as { image?: unknown } | null;

      const keys = keysOf(doc?.image);
      expect(keys).toContain("filename");
      expect(keys).not.toContain("sha256");
    });

    it("leaves it out of a Single's populated upload field", async () => {
      await t.nextly.updateSingle({
        slug: "homepage",
        data: { image: mediaId, _overwrite: true },
      });
      const single = (await t.nextly.findSingle({
        slug: "homepage",
        depth: 1,
      })) as { image?: unknown } | null;

      const keys = keysOf(single?.image);
      expect(keys).toContain("filename");
      expect(keys).not.toContain("sha256");
    });

    it("leaves it out of a folder's list of files", async () => {
      // The folder service's own list: the media service maps it to a picked
      // shape on the way out, which would hide a leak here.
      const contents = await new MediaFolderService(
        t.adapter,
        silent
      ).getFolderContents(null);
      expect(contents.success).toBe(true);
      const files = (contents.data?.mediaFiles ?? []) as unknown as Array<
        Record<string, unknown>
      >;

      const ours = files.find(file => file.id === mediaId);
      expect(ours).toBeDefined();
      expect(Object.keys(ours ?? {})).not.toContain("sha256");
    });
  }
);
