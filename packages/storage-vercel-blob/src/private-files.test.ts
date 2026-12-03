import { describe, expect, it } from "vitest";

import { keepsFilesPrivate, MediaStorage } from "nextly/storage";

import { vercelBlobStorage } from "./plugin";

const TOKEN = "vercel_blob_rw_teststore_secret";

describe("Vercel Blob: private files", () => {
  it("can keep files private when its store is private", () => {
    const plugin = vercelBlobStorage({
      token: TOKEN,
      access: "private" as never,
      collections: { contracts: true },
    });
    expect(keepsFilesPrivate(plugin.adapter)).toBe(true);
  });

  it("cannot keep files private when its store is public", () => {
    const plugin = vercelBlobStorage({
      token: TOKEN,
      collections: { contracts: true },
    });
    expect(keepsFilesPrivate(plugin.adapter)).toBe(false);
  });

  it("routes a private collection to a private store", () => {
    const storage = new MediaStorage({
      plugins: [
        vercelBlobStorage({ token: TOKEN, collections: { media: true } }),
        vercelBlobStorage({
          token: TOKEN,
          access: "private" as never,
          collections: { contracts: true },
        }),
      ],
      privateCollections: ["contracts"],
    });
    expect(() => storage.getPrivateFiles("contracts")).not.toThrow();
  });
});
