/**
 * A booted site offers its page route copies of an image at the widths its
 * media keeps, through the page builder's `pageBuilderImageCopies`.
 *
 * Booted with the page builder and a real media library, and asked through the
 * site's Direct API as a route's reader asks it, so the copies come from core
 * media the way a published page asks for them: by the image's id, and by its
 * address on the site's media route.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { deflateSync } from "node:zlib";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { requireNextly } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import {
  pageBuilderImageCopies,
  type ImageCopySite,
} from "../plugin-definition/image-copies";

/** CRC-32 of a PNG chunk's type and data. */
function crc32(bytes: Buffer): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A grey PNG `width` pixels wide. */
function png(width: number, height: number): Buffer {
  const row = Buffer.alloc(1 + width * 3, 128);
  row[0] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe.each(getConfiguredTestDialects())(
  "a site's image copies for its page route (%s)",
  (dialect: TestDialect) => {
    const plugin = pageBuilder();
    let t: TestNextly;
    let id = "";

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [plugin],
        seedPublic: true,
      });
      const file = png(2000, 100);
      const item = await t.nextly.media.upload({
        file: {
          data: file,
          name: "wide.png",
          mimetype: "image/png",
          size: file.length,
        },
      });
      id = item.id;
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("offers every kept width up to the one asked for, by id and by address", async () => {
      const copies = pageBuilderImageCopies(t.nextly);
      const byId = await copies({ id }, 1280);
      expect(byId.map(copy => copy.width)).toEqual([
        96, 160, 240, 320, 640, 960, 1280,
      ]);
      expect(byId[0]?.url).toMatch(new RegExp(`^/api/media/${id}/copy/96`));
      const byAddress = await copies({ url: `/api/media/${id}/raw` }, 640);
      expect(byAddress.map(copy => copy.width)).toEqual([
        96, 160, 240, 320, 640,
      ]);
    });

    it("answers through the site's own instance as it did when trusted, whatever the Public role holds", async () => {
      // The page route hands it the shared instance, which is checked: the
      // lookup asks for trust, as the renderer's image reads do.
      const copies = pageBuilderImageCopies(
        requireNextly() as unknown as ImageCopySite
      );
      // The control: while visitors may read media, the copies are offered.
      expect((await copies({ id }, 320)).map(copy => copy.width)).toEqual([
        96, 160, 240, 320,
      ]);
      const roles = await t.nextly.roles.find({ limit: 100 });
      const publicRole = roles.items.find(found => found.slug === "public");
      if (!publicRole) throw new Error("boot seeding made no Public role");
      const held = await t.nextly.roles.getPermissions({
        id: String(publicRole.id),
      });
      await t.nextly.roles.setPermissions({
        roleId: String(publicRole.id),
        permissionIds: held
          .filter(permission => permission.slug !== "read-media")
          .map(permission => String(permission.id)),
      });
      try {
        // A copy's address could not load for a visitor now, so none is
        // offered and the original is drawn, as before: answered, not refused.
        expect(await copies({ id }, 320)).toEqual([]);
      } finally {
        await t.nextly.roles.setPermissions({
          roleId: String(publicRole.id),
          permissionIds: held.map(permission => String(permission.id)),
        });
      }
    });

    it("offers no copy wider than the upload", async () => {
      const widths = (await pageBuilderImageCopies(t.nextly)({ id }, 3840)).map(
        copy => copy.width
      );
      expect(widths.at(-1)).toBe(1920);
    });
  }
);
