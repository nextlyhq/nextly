/**
 * A plugin reads a media item's stored bytes, as stored, capped at what it
 * can hold, on every dialect.
 *
 * What separates a correct read from the plausible broken ones:
 * - the bytes are the item's own, byte for byte (a read of another item, or
 *   of a resized copy, fails);
 * - an item larger than the cap is refused as too large before its bytes are
 *   read, by the size the library records (a read that buffers the whole file
 *   and then refuses spends the memory the cap exists to save);
 * - a missing item is NOT_FOUND, as `findById` answers.
 *
 * Each read asks as the plugin itself (`{ as: "system" }`): the read is
 * checked, and who may make it is `plugin-reads-checked`'s to show.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import { getMediaStorage } from "../../storage/storage";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

let current: TestNextly | undefined;
let ctx: PluginContext | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
  ctx = undefined;
});

const probe = definePlugin({
  name: "@test/media-read-probe",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(context: PluginContext) {
    ctx = context;
  },
} as never);

async function boot(dialect: TestDialect) {
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins: [probe],
  });
  return ctx!.services.media;
}

/** What `run` threw, or `undefined`. */
async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe.each(getConfiguredTestDialects())(
  "a plugin reading a media item's bytes (%s)",
  dialect => {
    it("answers the item's own bytes, and refuses one over the cap before reading it", async () => {
      const media = await boot(dialect);
      const bytes = pdfDocument("read by a plugin");
      const item = await media.upload(
        {
          buffer: bytes,
          filename: "statement.pdf",
          mimeType: "application/pdf",
          size: bytes.length,
        },
        { as: "system" }
      );

      const read = await media.readBytes(
        item.id,
        { maxBytes: bytes.length },
        { as: "system" }
      );
      expect(Buffer.from(read ?? []).equals(bytes)).toBe(true);

      const storageRead = vi.spyOn(
        getMediaStorage().getDefaultAdapter(),
        "read"
      );
      const refused = await thrown(() =>
        media.readBytes(
          item.id,
          { maxBytes: bytes.length - 1 },
          { as: "system" }
        )
      );
      expect((refused as NextlyError | undefined)?.code).toBe(
        "STORAGE_READ_TOO_LARGE"
      );
      expect(storageRead).not.toHaveBeenCalled();

      expect(
        NextlyError.isNotFound(
          await thrown(() =>
            media.readBytes(
              "no-such-item",
              { maxBytes: 1024 },
              { as: "system" }
            )
          )
        )
      ).toBe(true);
    });
  }
);
