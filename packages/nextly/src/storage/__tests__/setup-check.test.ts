/**
 * The setup card's storage check, run through each storage as it keys and
 * addresses files: the S3, Vercel Blob and UploadThing stand-ins
 * (`stand-in-bucket`) and the real local adapter in a folder of its own. Each
 * case asserts what a person would be told, that no file is left behind, and
 * that no key's value is ever in the answer.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../observability/logger", () => ({
  getNextlyLogger: () => ({ warn }),
}));

import { LocalStorageAdapter } from "../adapters/local-adapter";
import {
  checkStorage,
  lastCheckedStorage,
  missingKeyVariables,
  recordStorageCheck,
  STORAGE_CHECK_KEY,
  storageInUse,
} from "../setup-check";
import type { IStorageAdapter } from "../types";

import { Bucket } from "./stand-in-bucket";

/** A key's value no answer may ever carry. */
const SECRET = "vercel_blob_rw_SECRETVALUE123";

const SCHEMES = ["s3", "vercel-blob", "uploadthing"] as const;

beforeEach(() => {
  warn.mockClear();
});

describe("a check that works", () => {
  it.each(SCHEMES)(
    "through the %s stand-in, writes, reads back and leaves nothing",
    async scheme => {
      const bucket = new Bucket(scheme);
      const upload = vi.spyOn(bucket, "upload");
      expect(await checkStorage(bucket, {})).toEqual({ ok: true });
      // It wrote one file, named for what it is, and it is gone.
      expect(upload).toHaveBeenCalledTimes(1);
      expect(upload.mock.calls[0]?.[1].filename).toMatch(
        /^nextly-storage-check-[0-9a-f-]+\.txt$/
      );
      expect(bucket.files.size).toBe(0);
    }
  );

  describe("through the project's folder", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextly-storage-check-"));
    });
    afterEach(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it("writes, reads back and leaves no file", async () => {
      const local = new LocalStorageAdapter({
        basePath: dir,
        baseUrl: "/uploads",
      });
      expect(await checkStorage(local, {})).toEqual({ ok: true });
      const left = await fs.readdir(dir, {
        recursive: true,
        withFileTypes: true,
      });
      expect(left.filter(entry => entry.isFile())).toEqual([]);
    });
  });
});

describe("a check that fails", () => {
  /** A stand-in whose write fails as a storage does without its token, quoting it. */
  function refusingWrite(scheme: (typeof SCHEMES)[number]): Bucket {
    const bucket = new Bucket(scheme);
    bucket.upload = async () => {
      throw new Error(`Access denied for token ${SECRET}`);
    };
    return bucket;
  }

  it("names the variable not set, and never a value", async () => {
    const outcome = await checkStorage(refusingWrite("vercel-blob"), {});
    expect(outcome).toEqual({
      ok: false,
      stage: "write",
      missing: ["BLOB_READ_WRITE_TOKEN"],
    });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    // The reason goes to the operator's log, never to the answer.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "storage-setup-check-failed",
        stage: "write",
      })
    );
  });

  it("names each of S3's variables not set, in the order S3 reads them", async () => {
    const outcome = await checkStorage(refusingWrite("s3"), {
      S3_BUCKET: "media",
      AWS_ACCESS_KEY_ID: SECRET,
    });
    expect(outcome).toEqual({
      ok: false,
      stage: "write",
      missing: ["S3_REGION", "AWS_SECRET_ACCESS_KEY"],
    });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).not.toContain("media");
  });

  it("names no variable where every one is set, and says where it stopped", async () => {
    const outcome = await checkStorage(refusingWrite("uploadthing"), {
      UPLOADTHING_TOKEN: SECRET,
    });
    expect(outcome).toEqual({ ok: false, stage: "write", missing: [] });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  it("deletes the file when the bytes read back differ, and says the read failed", async () => {
    const bucket = new Bucket("s3");
    bucket.read = async () => Buffer.from("something else");
    const outcome = await checkStorage(bucket, {
      S3_BUCKET: "b",
      S3_REGION: "r",
      AWS_ACCESS_KEY_ID: "k",
      AWS_SECRET_ACCESS_KEY: "s",
    });
    expect(outcome).toEqual({ ok: false, stage: "read", missing: [] });
    expect(bucket.files.size).toBe(0);
  });

  it("says the delete failed when the file is still there afterwards", async () => {
    const bucket = new Bucket("vercel-blob");
    bucket.delete = async () => {};
    const outcome = await checkStorage(bucket, { BLOB_READ_WRITE_TOKEN: "t" });
    expect(outcome).toEqual({ ok: false, stage: "delete", missing: [] });
  });

  it("names nothing for a plugin's own storage, whose variables it does not know", () => {
    expect(missingKeyVariables("r2-direct", {})).toEqual([]);
  });
});

describe("what the check reads and records", () => {
  it("reads the storage by the type and name it gives", () => {
    const adapter = {
      getType: () => "r2-direct",
      getInfo: () => ({ type: "r2-direct", name: "Cloudflare R2" }),
    } as unknown as IStorageAdapter;
    expect(storageInUse(adapter)).toEqual({
      type: "r2-direct",
      name: "Cloudflare R2",
    });
    expect(storageInUse(new Bucket("s3"))).toEqual({ type: "s3" });
  });

  it("keeps the last success for the whole site, naming its storage", async () => {
    const rows = new Map<string, unknown>();
    const meta = {
      get: async <T>(key: string) => (rows.get(key) ?? null) as T | null,
      set: async (key: string, value: unknown) => {
        rows.set(key, value);
      },
    };
    expect(await lastCheckedStorage(meta)).toBeUndefined();
    await recordStorageCheck(meta, "s3", new Date("2026-11-30T12:00:00Z"));
    expect(rows.get(STORAGE_CHECK_KEY)).toEqual({
      storage: "s3",
      at: "2026-11-30T12:00:00.000Z",
    });
    expect(await lastCheckedStorage(meta)).toBe("s3");
  });
});
