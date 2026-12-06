/**
 * The documented private-files setup on S3: one `s3Storage` for public media,
 * a second with no public URL for private files.
 *
 * Both plugins are named "s3-storage". The broken implementation this
 * separates from keeps registered plugins by name, so the second replaces
 * the first and the public store's client uploads find no plugin. Presigning
 * is local computation, so the real SDK signs here with test credentials.
 */
import { describe, expect, it } from "vitest";

import { keepsFilesPrivate, MediaStorage } from "nextly/storage";

import { s3Storage } from "./plugin";

const credentials = {
  region: "us-east-1",
  accessKeyId: "AKIATESTKEY",
  secretAccessKey: "test-secret",
};

describe("a public and a private s3Storage side by side", () => {
  const publicMedia = s3Storage({
    ...credentials,
    bucket: "acme-media",
    publicUrl: "https://cdn.acme.test",
    collections: { media: { clientUploads: true } },
  });
  const privateFiles = s3Storage({
    ...credentials,
    bucket: "acme-private",
    defaultForPrivateFiles: true,
    collections: {},
  });

  it("keeps public media's client uploads working", async () => {
    const storage = new MediaStorage({
      plugins: [publicMedia, privateFiles],
      privateCollections: ["form-files"],
    });
    expect(storage.getPlugins()).toHaveLength(2);
    const upload = await storage.getClientUploadUrl(
      "photo.jpg",
      "image/jpeg",
      "media",
      { size: 1024 }
    );
    expect(upload?.uploadUrl).toContain("acme-media");
  });

  it("keeps private collections no plugin lists in the private bucket", () => {
    const storage = new MediaStorage({
      plugins: [publicMedia, privateFiles],
      privateCollections: ["form-files"],
    });
    expect(keepsFilesPrivate(privateFiles.adapter)).toBe(true);
    expect(keepsFilesPrivate(publicMedia.adapter)).toBe(false);
    expect(storage.getPrivateFiles("form-files").collection).toBe("form-files");
    // In the bucket, not the local private folder.
    expect(storage.getAdapterOrNull("form-files")?.getType()).toBe("s3");
  });

  it("says how to fix a bucket behind a public URL", () => {
    expect(publicMedia.adapter.getInfo?.().privateFilesHint).toMatch(
      /publicUrl/
    );
  });
});
