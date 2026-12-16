/**
 * A private Vercel Blob store: private files written, linked and read with no
 * public address, and the store routed to by core.
 *
 * The SDK is faked and every assertion is on what the adapter asks of it. The
 * broken implementation each case separates it from is the public path:
 * `put` with `access: "public"` under a name of the file's own with a random
 * suffix, cached for a year, and read back through the blob's public
 * download URL.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "nextly/errors";
import { keepsFilesPrivate, MediaStorage } from "nextly/storage";
import { StorageReadTooLargeError } from "nextly/storage/read-errors";

import { VercelBlobStorageAdapter } from "./adapter";
import { vercelBlobStorage } from "./plugin";

const sdk = vi.hoisted(() => ({
  put: vi.fn(),
  head: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
  issueSignedToken: vi.fn(),
  presignUrl: vi.fn(),
}));

const fetchStoredBytes = vi.hoisted(() => vi.fn());

vi.mock("nextly/storage/fetch-stored-bytes", async importOriginal => {
  const actual =
    await importOriginal<typeof import("nextly/storage/fetch-stored-bytes")>();
  return { ...actual, fetchStoredBytes };
});

vi.mock("@vercel/blob", () => {
  // A real class, so the adapter's `instanceof` check is the one exercised.
  class BlobNotFoundError extends Error {}
  return { ...sdk, list: vi.fn(), BlobNotFoundError };
});

const TOKEN = "vercel_blob_rw_privstore_secret";
const NOW = new Date("2026-12-03T12:00:00.000Z");
const KEY = "files/form-files/8c0d1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d";

function privateAdapter(
  extra: Partial<ConstructorParameters<typeof VercelBlobStorageAdapter>[0]> = {}
): VercelBlobStorageAdapter {
  return new VercelBlobStorageAdapter({
    token: TOKEN,
    access: "private",
    ...extra,
  });
}

async function notFound(): Promise<Error> {
  const { BlobNotFoundError } = await import("@vercel/blob");
  return new BlobNotFoundError();
}

/** The error a call threw, or `undefined` when it returned. */
async function thrown(call: () => unknown): Promise<unknown> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return error;
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const fn of Object.values(sdk)) fn.mockReset();
  fetchStoredBytes.mockReset();
  sdk.put.mockImplementation(async (pathname: string) => ({
    pathname,
    url: `https://privstore.private.blob.vercel-storage.com/${pathname}`,
  }));
  sdk.issueSignedToken.mockResolvedValue({
    delegationToken: "delegation",
    clientSigningToken: "signing",
    validUntil: NOW.getTime() + 3_600_000,
  });
  sdk.presignUrl.mockImplementation(
    async (
      _token: unknown,
      options: { operation: string; pathname: string }
    ) => ({
      presignedUrl:
        options.operation === "put"
          ? `https://vercel.com/api/blob/?pathname=${encodeURIComponent(options.pathname)}&vercel-blob-signature=s`
          : `https://privstore.private.blob.vercel-storage.com/${options.pathname}?cache=0&vercel-blob-signature=s`,
    })
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("whether the store keeps files private", () => {
  it("says so for a private store, and core agrees", () => {
    const adapter = privateAdapter();
    expect(adapter.getInfo().supportsPrivateFiles).toBe(true);
    expect(keepsFilesPrivate(adapter)).toBe(true);
  });

  it("does not for a public store, and says how to fix it", () => {
    const adapter = new VercelBlobStorageAdapter({ token: TOKEN });
    expect(adapter.getInfo().supportsPrivateFiles).toBe(false);
    expect(keepsFilesPrivate(adapter)).toBe(false);
    expect(adapter.getInfo().privateFilesHint).toContain('access: "private"');
  });
});

describe("writing a private file", () => {
  it("puts it private, at exactly the key, cached at the shortest time", async () => {
    const bytes = Buffer.from("%PDF-1.4");
    await privateAdapter().putPrivate(KEY, bytes, {
      mimeType: "application/pdf",
    });
    expect(sdk.put).toHaveBeenCalledWith(KEY, bytes, {
      access: "private",
      token: TOKEN,
      contentType: "application/pdf",
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 60,
    });
  });

  it("is refused on a public store before anything is written", async () => {
    const adapter = new VercelBlobStorageAdapter({ token: TOKEN });
    const error = await thrown(() =>
      adapter.putPrivate(KEY, Buffer.from("x"), { mimeType: "text/plain" })
    );
    expect(NextlyError.is(error)).toBe(true);
    expect(sdk.put).not.toHaveBeenCalled();
  });
});

describe("the upload link", () => {
  it("is scoped to the key, its type and size, for at most five minutes", async () => {
    const link = await privateAdapter().getPrivateUploadUrl(
      KEY,
      "application/pdf",
      { contentLength: 48_213, expiresIn: 900 }
    );
    const validUntil = NOW.getTime() + 300_000;
    expect(sdk.issueSignedToken).toHaveBeenCalledWith({
      token: TOKEN,
      pathname: KEY,
      operations: ["put"],
      validUntil,
      allowedContentTypes: ["application/pdf"],
      maximumSizeInBytes: 48_213,
    });
    expect(sdk.presignUrl).toHaveBeenCalledWith(
      { delegationToken: "delegation", clientSigningToken: "signing" },
      {
        operation: "put",
        pathname: KEY,
        access: "private",
        validUntil,
        allowedContentTypes: ["application/pdf"],
        maximumSizeInBytes: 48_213,
        addRandomSuffix: false,
        allowOverwrite: false,
        cacheControlMaxAge: 60,
      }
    );
    expect(link).toEqual({
      uploadUrl: expect.stringContaining("vercel.com/api/blob"),
      path: KEY,
      method: "PUT",
      headers: {
        "Content-Type": "application/pdf",
        "x-content-type": "application/pdf",
        "x-vercel-blob-access": "private",
      },
      expiresAt: new Date(validUntil),
    });
  });

  it("lasts what was asked when that is shorter", async () => {
    await privateAdapter().getPrivateUploadUrl(KEY, "image/png", {
      contentLength: 10,
      expiresIn: 120,
    });
    expect(sdk.issueSignedToken.mock.calls[0]?.[0]).toMatchObject({
      validUntil: NOW.getTime() + 120_000,
    });
  });
});

describe("the download link", () => {
  it("is a read of the key alone, uncached, as an attachment, for at most a minute", async () => {
    const url = await privateAdapter().getPrivateDownloadUrl(KEY, {
      expiresIn: 600,
      contentDisposition: 'attachment; filename="a.pdf"',
    });
    const validUntil = NOW.getTime() + 60_000;
    expect(sdk.issueSignedToken).toHaveBeenCalledWith({
      token: TOKEN,
      pathname: KEY,
      operations: ["get"],
      validUntil,
    });
    expect(sdk.presignUrl).toHaveBeenCalledWith(
      { delegationToken: "delegation", clientSigningToken: "signing" },
      {
        operation: "get",
        pathname: KEY,
        access: "private",
        validUntil,
        useCache: false,
      }
    );
    expect(new URL(url).searchParams.get("download")).toBe("1");
    expect(new URL(url).searchParams.get("vercel-blob-signature")).toBe("s");
  });

  it("lasts what was asked when that is shorter", async () => {
    await privateAdapter().getPrivateDownloadUrl(KEY, {
      expiresIn: 15,
      contentDisposition: "attachment",
    });
    expect(sdk.issueSignedToken.mock.calls[0]?.[0]).toMatchObject({
      validUntil: NOW.getTime() + 15_000,
    });
  });
});

describe("reading a private file back", () => {
  it("describes it without its bytes, or answers null when it is not there", async () => {
    sdk.head.mockResolvedValueOnce({
      size: 8,
      contentType: "application/pdf",
      uploadedAt: NOW,
    });
    expect(await privateAdapter().head(KEY)).toEqual({
      size: 8,
      contentType: "application/pdf",
      lastModified: NOW,
    });
    expect(sdk.head).toHaveBeenCalledWith(KEY, { token: TOKEN });

    sdk.head.mockRejectedValueOnce(await notFound());
    expect(await privateAdapter().head(KEY)).toBeNull();
  });

  it("does not read an outage as a missing file", async () => {
    sdk.head.mockRejectedValueOnce(new Error("store suspended"));
    expect(await thrown(() => privateAdapter().head(KEY))).toBeInstanceOf(
      Error
    );
  });

  it("streams it from the store itself, never a cached copy", async () => {
    const stream = new Blob(["%PDF-1.4"]).stream();
    sdk.get.mockResolvedValueOnce({ statusCode: 200, stream });
    expect(await privateAdapter().readStream(KEY)).toBe(stream);
    expect(sdk.get).toHaveBeenCalledWith(KEY, {
      access: "private",
      token: TOKEN,
      useCache: false,
      abortSignal: expect.any(AbortSignal),
    });

    sdk.get.mockResolvedValueOnce(null);
    expect(await privateAdapter().readStream(KEY)).toBeNull();
  });

  it("reads its bytes through the store, not a public address, within the cap", async () => {
    sdk.get.mockResolvedValueOnce({
      statusCode: 200,
      stream: new Blob(["%PDF-1.4"]).stream(),
    });
    const bytes = await privateAdapter().read(KEY, { maxBytes: 100 });
    expect(bytes?.toString()).toBe("%PDF-1.4");
    expect(fetchStoredBytes).not.toHaveBeenCalled();

    sdk.get.mockResolvedValueOnce({
      statusCode: 200,
      stream: new Blob(["%PDF-1.4"]).stream(),
    });
    expect(
      await thrown(() => privateAdapter().read(KEY, { maxBytes: 4 }))
    ).toBeInstanceOf(StorageReadTooLargeError);

    sdk.get.mockResolvedValueOnce(null);
    expect(await privateAdapter().read(KEY)).toBeNull();
  });
});

describe("a private store forms no public address", () => {
  it("refuses upload, a public URL and a written copy before anything is written", async () => {
    const adapter = privateAdapter();
    expect(
      NextlyError.is(
        await thrown(() =>
          adapter.upload(Buffer.from("x"), {
            filename: "a.png",
            mimeType: "image/png",
          })
        )
      )
    ).toBe(true);
    expect(NextlyError.is(await thrown(() => adapter.getPublicUrl(KEY)))).toBe(
      true
    );
    expect(
      NextlyError.is(
        await thrown(() =>
          adapter.uploadAt(
            `https://privstore.private.blob.vercel-storage.com/${KEY}-w100`,
            Buffer.from("x"),
            { mimeType: "image/png" }
          )
        )
      )
    ).toBe(true);
    expect(sdk.put).not.toHaveBeenCalled();
  });
});

describe("credentials", () => {
  it("uses the store id with Vercel's own OIDC token when no token is given", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_publicstore_secret");
    await privateAdapter({
      token: undefined,
      storeId: "store_PrivStore",
    }).putPrivate(KEY, Buffer.from("x"), { mimeType: "text/plain" });
    const options = sdk.put.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(options.storeId).toBe("store_PrivStore");
    // Never the other store's token from the environment.
    expect(options).not.toHaveProperty("token");
  });

  it("falls back to the store id Vercel adds when a store is connected", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    vi.stubEnv("BLOB_STORE_ID", "store_Connected");
    await privateAdapter({ token: undefined }).putPrivate(
      KEY,
      Buffer.from("x"),
      { mimeType: "text/plain" }
    );
    expect(sdk.put.mock.calls[0]?.[2]).toMatchObject({
      storeId: "store_Connected",
    });
  });

  it("is refused at first use with neither, naming both ways to give one", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    vi.stubEnv("BLOB_STORE_ID", "");
    const error = await thrown(() =>
      privateAdapter({ token: undefined }).putPrivate(KEY, Buffer.from("x"), {
        mimeType: "text/plain",
      })
    );
    expect(String((error as Error).message)).toContain("storeId");
    expect(String((error as Error).message)).toContain("BLOB_READ_WRITE_TOKEN");
    expect(sdk.put).not.toHaveBeenCalled();
  });
});

describe("the plugin", () => {
  it("makes a private store the home of private files unless told otherwise", () => {
    const store = vercelBlobStorage({ token: TOKEN, access: "private" });
    expect(store.defaultForPrivateFiles).toBe(true);
    expect(store.collections).toEqual({});
    expect(store.name).toBe("vercel-blob-storage-private");
    expect(
      vercelBlobStorage({
        token: TOKEN,
        access: "private",
        defaultForPrivateFiles: false,
        collections: { contracts: true },
      }).defaultForPrivateFiles
    ).not.toBe(true);
  });

  it("leaves a public store as it was", () => {
    const store = vercelBlobStorage({
      token: TOKEN,
      collections: { media: true },
    });
    expect(store.defaultForPrivateFiles).toBeUndefined();
    expect(store.name).toBe("vercel-blob-storage");
  });
});

describe("routed by core beside a public media store", () => {
  function site(privateOptions: Parameters<typeof vercelBlobStorage>[0]) {
    return new MediaStorage({
      plugins: [
        vercelBlobStorage({
          token: "vercel_blob_rw_publicstore_secret",
          collections: { media: true },
        }),
        vercelBlobStorage(privateOptions),
      ],
      privateCollections: ["form-files"],
    });
  }

  it("keeps a plugin's private collection, which the site never listed, in the private store", async () => {
    const storage = site({ token: TOKEN, access: "private" });
    const files = storage.getPrivateFiles("form-files");
    const key = files.newKey();
    expect(key.startsWith("files/form-files/")).toBe(true);

    await files.put(key, Buffer.from("%PDF-1.4"), {
      mimeType: "application/pdf",
    });
    expect(sdk.put).toHaveBeenCalledWith(
      key,
      Buffer.from("%PDF-1.4"),
      expect.objectContaining({ access: "private", token: TOKEN })
    );

    const link = await files.downloadUrl(key, { filename: "cv.pdf" });
    expect(link).toContain("privstore.private.blob.vercel-storage.com");
    expect(sdk.issueSignedToken).toHaveBeenLastCalledWith(
      expect.objectContaining({ token: TOKEN, pathname: key })
    );

    await files.delete(key);
    expect(sdk.del).toHaveBeenCalledWith(key, { token: TOKEN });

    // Public media still goes to the public store, as before.
    await storage.upload(Buffer.from("png"), {
      filename: "a.png",
      mimeType: "image/png",
      collection: "media",
    });
    expect(sdk.put).toHaveBeenLastCalledWith(
      "a.png",
      Buffer.from("png"),
      expect.objectContaining({
        access: "public",
        token: "vercel_blob_rw_publicstore_secret",
      })
    );
  });

  it("refuses a private collection listed on the public store, saying how to fix it", async () => {
    const storage = new MediaStorage({
      plugins: [
        vercelBlobStorage({
          token: TOKEN,
          collections: { media: true, "form-files": true },
        }),
      ],
      privateCollections: ["form-files"],
    });
    const error = await thrown(() => storage.getPrivateFiles("form-files"));
    expect(NextlyError.isCode(error, "CONFIGURATION_ERROR")).toBe(true);
    expect((error as NextlyError).logMessage).toContain('access: "private"');
    expect(sdk.put).not.toHaveBeenCalled();
  });
});
