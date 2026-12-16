/**
 * The setup card's storage check, run through each storage as it keys and
 * addresses files: the S3 and Vercel Blob stand-ins and `own-keys`, a storage
 * that chooses every key itself (`stand-in-bucket`), and the real local
 * adapter in a folder of its own. Each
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
  mediaUploadRoute,
  missingKeyVariables,
  recordStorageCheck,
  STORAGE_CHECK_KEY,
  storageInUse,
  storagePlace,
} from "../setup-check";
import type { IStorageAdapter } from "../types";

import { Bucket } from "./stand-in-bucket";

/** A key's value no answer may ever carry. */
const SECRET = "vercel_blob_rw_SECRETVALUE123";

const SCHEMES = ["s3", "vercel-blob", "own-keys"] as const;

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
        /^nextly-storage-check-[0-9a-f-]+\.png$/
      );
      // An image, as an image upload is: a storage that admits images by type or by their
      // bytes is checked on what it is set up to take.
      expect(upload.mock.calls[0]?.[1].mimeType).toBe("image/png");
      expect(upload.mock.calls[0]?.[0].subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a"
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

  it("names no variable for S3, whose keys each project names itself, and never a value", async () => {
    const outcome = await checkStorage(refusingWrite("s3"), {
      S3_BUCKET: "media",
      AWS_ACCESS_KEY_ID: SECRET,
    });
    expect(outcome).toEqual({ ok: false, stage: "write", missing: [] });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).not.toContain("media");
  });

  it("names no variable when the write got past the key and the read or delete failed", async () => {
    // The token is unset, yet the storage took the write: the key is not what failed.
    const bucket = new Bucket("vercel-blob");
    bucket.read = async () => Buffer.from("something else");
    expect(await checkStorage(bucket, {})).toEqual({
      ok: false,
      stage: "read",
      missing: [],
    });
  });

  it("names no variable where every one is set, and says where it stopped", async () => {
    const outcome = await checkStorage(refusingWrite("vercel-blob"), {
      BLOB_READ_WRITE_TOKEN: SECRET,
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

  it("does not take an outage after the delete for the file being gone", async () => {
    // The built-in cloud storages answer `exists` false for any failed lookup, an outage among
    // them; their `read` says missing only when the store says so. Asked after the delete, an
    // outage is a failed check, never a success recorded over a file that may still be there.
    const bucket = new Bucket("vercel-blob");
    const read = bucket.read.bind(bucket);
    const remove = bucket.delete.bind(bucket);
    let deleted = false;
    bucket.delete = async filePath => {
      await remove(filePath);
      deleted = true;
    };
    bucket.read = async filePath => {
      if (deleted) throw new Error("503 Service Unavailable");
      return read(filePath);
    };
    bucket.exists = async () => false;
    const outcome = await checkStorage(bucket, { BLOB_READ_WRITE_TOKEN: "t" });
    expect(outcome).toEqual({ ok: false, stage: "delete", missing: [] });
  });

  it("names nothing for a plugin's own storage, whose variables it does not know", () => {
    expect(missingKeyVariables("r2-direct", {})).toEqual([]);
    // Not a name any object has of its own: never read as a list of variables.
    expect(missingKeyVariables("constructor", {})).toEqual([]);
    expect(missingKeyVariables("toString", {})).toEqual([]);
  });
});

describe("where and how long the check writes", () => {
  it("writes under the folder the media collection keeps its files in, as an upload does", async () => {
    const bucket = new Bucket("s3");
    const upload = vi.spyOn(bucket, "upload");
    expect(await checkStorage(bucket, {}, { folder: "site-a/" })).toEqual({
      ok: true,
    });
    expect(upload.mock.calls[0]?.[1].folder).toBe("site-a/");
  });

  it("names the media collection on its write, as every image upload does", async () => {
    // A storage may choose its namespace or policy by the collection it is told: the check takes
    // the path an image takes.
    const bucket = new Bucket("s3");
    const upload = vi.spyOn(bucket, "upload");
    await checkStorage(bucket, {});
    expect(upload.mock.calls[0]?.[1].collection).toBe("media");
  });

  it("gives up on a storage whose read after the delete does not answer within the deadline", async () => {
    const bucket = new Bucket("vercel-blob");
    const read = bucket.read.bind(bucket);
    let reads = 0;
    bucket.read = filePath => {
      reads += 1;
      // The read-back answers; the look after the delete hangs.
      return reads === 1 ? read(filePath) : new Promise<never>(() => undefined);
    };
    const outcome = await checkStorage(
      bucket,
      { BLOB_READ_WRITE_TOKEN: "t" },
      { deadlineMs: 20 }
    );
    expect(outcome).toEqual({ ok: false, stage: "delete", missing: [] });
  });

  it.each(["upload", "delete"] as const)(
    "gives up on a storage whose %s does not answer within the deadline",
    async call => {
      const bucket = new Bucket("vercel-blob");
      const hung = () => new Promise<never>(() => undefined);
      (bucket as unknown as Record<string, unknown>)[call] = hung;
      const outcome = await checkStorage(
        bucket,
        { BLOB_READ_WRITE_TOKEN: "t" },
        { deadlineMs: 20 }
      );
      expect(outcome).toEqual({
        ok: false,
        stage: call === "upload" ? "write" : "delete",
        missing: [],
      });
    }
  );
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

  it("reads a storage that throws while naming itself as unknown, never past the check", async () => {
    // A plugin's storage checking its configuration as it names itself: its message, which
    // may quote a key, must not reach the route's error log through a throw.
    const bucket = new Bucket("s3");
    bucket.getType = () => {
      throw new Error(`bad config: ${SECRET}`);
    };
    Object.assign(bucket, {
      getInfo: () => {
        throw new Error(`bad config: ${SECRET}`);
      },
    });
    expect(storageInUse(bucket)).toEqual({ type: "unknown" });
    expect(storagePlace(bucket).storage).toBe("unknown");
    expect(await checkStorage(bucket, {})).toEqual({ ok: true });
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
    await recordStorageCheck(
      meta,
      { storage: "s3", place: "abc" },
      new Date("2026-11-30T12:00:00Z")
    );
    expect(rows.get(STORAGE_CHECK_KEY)).toEqual({
      storage: "s3",
      place: "abc",
      at: "2026-11-30T12:00:00.000Z",
    });
    expect(await lastCheckedStorage(meta)).toEqual({
      storage: "s3",
      place: "abc",
    });
  });
});

describe("what the server log is told of a failure", () => {
  /** Every entry the check logged, as one text. */
  const logged = () =>
    warn.mock.calls.map(([entry]) => JSON.stringify(entry)).join("\n");

  /** A storage error as an SDK throws one: a name, a code, a status, and prose. */
  function storageError(
    message: string,
    fields: { name?: string; code?: unknown; status?: unknown } = {}
  ): Error {
    const error = new Error(message);
    if (fields.name !== undefined) error.name = fields.name;
    return Object.assign(error, {
      ...(fields.code === undefined ? {} : { code: fields.code }),
      ...(fields.status === undefined
        ? {}
        : { $metadata: { httpStatusCode: fields.status } }),
    });
  }

  it("logs what kind of failure it was: the error's name, code and status", async () => {
    const bucket = new Bucket("s3");
    bucket.upload = async () => {
      throw storageError("Access Denied", {
        name: "AccessDenied",
        code: "AccessDenied",
        status: 403,
      });
    };
    await checkStorage(bucket, {});
    expect(warn).toHaveBeenCalledWith({
      kind: "storage-setup-check-failed",
      storage: "s3",
      stage: "write",
      error: "AccessDenied",
      code: "AccessDenied",
      status: 403,
    });
  });

  it.each<[string, string, Record<string, string>]>([
    [
      "a long key",
      `Access denied for token ${SECRET}`,
      { BLOB_READ_WRITE_TOKEN: SECRET },
    ],
    [
      "a short key",
      "Signature for pw-7 does not match",
      { AWS_SECRET_ACCESS_KEY: "pw-7" },
    ],
    ["a punctuated password in no variable", "Bad password p@ss!", {}],
  ])(
    "never logs the storage's own words, which may quote %s",
    async (_, message, env) => {
      const bucket = new Bucket("vercel-blob");
      bucket.upload = async () => {
        throw storageError(message);
      };
      await checkStorage(bucket, env);
      expect(warn).toHaveBeenCalled();
      expect(logged()).not.toContain(message);
      for (const word of message.split(" ").filter(w => w.length > 3)) {
        expect(logged()).not.toContain(word);
      }
    }
  );

  it("answers, and logs safely, a storage whose upload throws before it returns a promise", async () => {
    // A storage checking its keys before it starts: the throw is the check's write failure,
    // never an error that leaves the check with its words unlogged-safe.
    const bucket = new Bucket("vercel-blob");
    bucket.upload = () => {
      throw new Error(`Bad token ${SECRET}`);
    };
    expect(
      await checkStorage(bucket, { BLOB_READ_WRITE_TOKEN: SECRET })
    ).toEqual({ ok: false, stage: "write", missing: [] });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "write", error: "Error" })
    );
    expect(logged()).not.toContain(SECRET);
  });

  it("logs a code only when it is a code, never prose a storage put there", async () => {
    const bucket = new Bucket("s3");
    bucket.upload = async () => {
      throw storageError("x", { code: "bad key hunter2 rejected" });
    };
    await checkStorage(bucket, {});
    expect(logged()).not.toContain("hunter2");
    expect(warn.mock.calls[0]?.[0]).not.toHaveProperty("code");
  });

  it("logs the check's own finding in its words, which it wrote itself", async () => {
    const bucket = new Bucket("vercel-blob");
    bucket.delete = async () => {};
    await checkStorage(bucket, { BLOB_READ_WRITE_TOKEN: "t" });
    expect(logged()).toContain("the file is still there after it was deleted");
  });
});

describe("an upload that answers after the check gave up", () => {
  it("is deleted once it lands, so a slow storage keeps no file", async () => {
    const bucket = new Bucket("s3");
    const upload = bucket.upload.bind(bucket);
    let landed: () => void = () => undefined;
    const done = new Promise<void>(resolve => {
      landed = resolve;
    });
    bucket.upload = async (buffer, options) => {
      await new Promise(resolve => setTimeout(resolve, 60));
      const result = await upload(buffer, options);
      landed();
      return result;
    };
    const outcome = await checkStorage(bucket, {}, { deadlineMs: 10 });
    expect(outcome).toEqual({ ok: false, stage: "write", missing: [] });
    await done;
    await vi.waitFor(() => expect(bucket.files.size).toBe(0));
  });
});

describe("which storage a success was through", () => {
  it("records where the storage points, beside its type", async () => {
    const rows = new Map<string, unknown>();
    const meta = {
      get: async <T>(key: string) => (rows.get(key) ?? null) as T | null,
      set: async (key: string, value: unknown) => {
        rows.set(key, value);
      },
    };
    const bucket = new Bucket("s3");
    await recordStorageCheck(meta, storagePlace(bucket), new Date());
    expect(await lastCheckedStorage(meta)).toEqual(storagePlace(bucket));
  });

  it("tells two storages of one type apart by where they point", () => {
    const one = new Bucket("s3");
    const other = new Bucket("s3");
    other.getPublicUrl = (path: string) =>
      `https://other-bucket.s3.eu-west-1.amazonaws.com/${path}`;
    expect(storagePlace(one).storage).toBe("s3");
    expect(storagePlace(one)).not.toEqual(storagePlace(other));
    expect(storagePlace(one)).toEqual(storagePlace(new Bucket("s3")));
  });

  it("tells one storage's folders apart: a new media prefix is a place not yet checked", () => {
    // A key may reach one folder of a bucket and not another, so the folder uploads go to is
    // part of where they go.
    const bucket = new Bucket("s3");
    expect(storagePlace(bucket, "site-a/")).not.toEqual(
      storagePlace(bucket, "site-b/")
    );
    expect(storagePlace(bucket, "site-a/")).not.toEqual(storagePlace(bucket));
    expect(storagePlace(bucket, "site-a/")).toEqual(
      storagePlace(new Bucket("s3"), "site-a/")
    );
  });

  it("reads the media collection's storage and its folder there as uploads do", () => {
    const bucket = new Bucket("s3");
    const asked: string[] = [];
    const media = {
      getAdapterForCollection: (collection: string) => {
        asked.push(collection);
        return bucket;
      },
      getCollectionConfig: (collection: string) => {
        asked.push(collection);
        return { prefix: "site-a/" };
      },
    };
    expect(mediaUploadRoute(media)).toEqual({
      adapter: bucket,
      folder: "site-a/",
    });
    expect(asked).toEqual(["media", "media"]);
    expect(
      mediaUploadRoute({ ...media, getCollectionConfig: () => undefined })
    ).toEqual({ adapter: bucket });
  });
});
