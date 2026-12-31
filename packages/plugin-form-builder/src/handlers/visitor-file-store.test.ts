/**
 * Visitors' files where the site cannot keep them: refused closed, with
 * nothing written, the reason in the log, and the admin told.
 *
 * What separates a correct implementation from the plausible broken ones:
 * - this server's own disk on a serverless host refuses every file before
 *   `ctx.files.store` is called (a write that fails, or one that succeeds and
 *   is lost, is the defect), while the same disk on a lasting server keeps it;
 * - a storage Nextly refuses as not private is refused too, and a different
 *   failure of the check is not mistaken for it;
 * - a store failing for any reason but the file itself is `503`, logged, and
 *   remembered for the admin until a file is stored again, while Nextly
 *   refusing the file itself stays the visitor's validation error.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formBuilder } from "../plugin";

import {
  fileStoreProblem,
  fileStoreWarning,
  noteStoreOutcome,
  serverlessHost,
  uploadsStatus,
} from "./visitor-file-store";
import { storeVisitorFile, type VisitorUploadContext } from "./visitor-upload";

const { config } = formBuilder({});

/** A context whose files are kept where `storageOf` says, or refused. */
function context(storage: () => { type: string; local: boolean }) {
  const store = vi.fn(async () => ({
    id: "f1",
    filename: "cv.pdf",
    mimeType: "application/pdf",
    size: 8,
  }));
  const error = vi.fn();
  const createEntry = vi.fn(async () => ({ id: "u1" }));
  const ctx = {
    self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
    logger: { warn: vi.fn(), info: vi.fn(), error, debug: vi.fn() },
    services: { collections: { createEntry } },
    files: { storageOf: vi.fn(storage), store, delete: vi.fn() },
  } as unknown as VisitorUploadContext;
  return { ctx, store, error, createEntry };
}

const local = () => ({ type: "local", local: true });
const bucket = () => ({ type: "s3", local: false });

function upload(ctx: VisitorUploadContext) {
  return storeVisitorFile(ctx, config, {
    formId: "form-1",
    field: { type: "file", name: "cv", accept: ".pdf" },
    file: new File(["%PDF-1.4"], "cv.pdf", { type: "application/pdf" }),
  });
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

afterEach(() => {
  vi.unstubAllEnvs();
  noteStoreOutcome(true);
});

describe("where this server runs", () => {
  it("names the serverless host its environment says, and none elsewhere", () => {
    expect(serverlessHost({ VERCEL: "1" })).toBe("Vercel");
    expect(serverlessHost({ AWS_LAMBDA_FUNCTION_NAME: "fn" })).toBe(
      "AWS Lambda"
    );
    expect(serverlessHost({ NODE_ENV: "production" })).toBeUndefined();
  });
});

describe("whether visitors' files can be kept", () => {
  it("refuses this server's disk on a serverless host, and keeps it on a lasting server", () => {
    const { ctx } = context(local);
    expect(fileStoreProblem(ctx, { VERCEL: "1" })).toEqual({
      kind: "ephemeral-disk",
      host: "Vercel",
    });
    expect(fileStoreProblem(ctx, {})).toBeUndefined();
    expect(fileStoreProblem(context(bucket).ctx, { VERCEL: "1" })).toBe(
      undefined
    );
  });

  it("refuses a storage Nextly says cannot keep them private, and nothing else as that", () => {
    const refused = context(() => {
      throw NextlyError.configuration({ logMessage: "public bucket" });
    });
    expect(fileStoreProblem(refused.ctx, {})).toEqual({ kind: "not-private" });
    const broken = context(() => {
      throw new Error("not a storage refusal");
    });
    expect(() => fileStoreProblem(broken.ctx, {})).toThrow(
      "not a storage refusal"
    );
  });

  it("says in the start's warning what to put in the config, and where it is written up", () => {
    const netlify = fileStoreWarning({
      kind: "ephemeral-disk",
      host: "Netlify",
    });
    expect(netlify).toContain("s3Storage(");
    expect(netlify).toContain('collections: { "form-files": true }');
    expect(netlify).toContain("No publicUrl");
    expect(netlify).not.toContain("vercelBlobStorage(");
    expect(netlify).toContain(
      "https://nextlyhq.com/docs/plugins/form-builder#where-visitors-files-are-kept"
    );
    expect(fileStoreWarning({ kind: "not-private" })).toContain("s3Storage(");
  });

  it("gives a site on Vercel the private Blob store as its fix", () => {
    const vercel = fileStoreWarning({ kind: "ephemeral-disk", host: "Vercel" });
    expect(vercel).toContain("vercelBlobStorage(");
    expect(vercel).toContain('access: "private"');
    expect(vercel).not.toContain("s3Storage(");
  });
});

describe("a visitor's file where it cannot be kept", () => {
  it("is refused with 503 on a serverless host's own disk, before anything is stored", async () => {
    vi.stubEnv("VERCEL", "1");
    const { ctx, store, error, createEntry } = context(local);
    const refusal = await thrown(() => upload(ctx));
    expect(NextlyError.isCode(refusal, "SERVICE_UNAVAILABLE")).toBe(true);
    expect(store).not.toHaveBeenCalled();
    expect(createEntry).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Vercel"));
    expect(uploadsStatus(ctx)).toMatchObject({
      ok: false,
      problem: "ephemeral-disk",
      host: "Vercel",
    });
  });

  it("is stored on a lasting server's own disk", async () => {
    const { ctx, store } = context(local);
    await expect(upload(ctx)).resolves.toMatchObject({
      ok: true,
      fileId: "f1",
    });
    expect(store).toHaveBeenCalledTimes(1);
    expect(uploadsStatus(ctx)).toMatchObject({ ok: true });
  });

  it("is refused with 503 when storing fails, and the admin is told until one is stored", async () => {
    const { ctx, store, error } = context(bucket);
    store.mockRejectedValueOnce(new Error("EROFS: read-only file system"));
    const refusal = await thrown(() => upload(ctx));
    expect(NextlyError.isCode(refusal, "SERVICE_UNAVAILABLE")).toBe(true);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("could not be stored"),
      expect.objectContaining({ error: "EROFS: read-only file system" })
    );
    expect(uploadsStatus(ctx)).toMatchObject({
      ok: false,
      problem: "store-failed",
    });

    await upload(ctx);
    expect(uploadsStatus(ctx)).toMatchObject({ ok: true });
  });

  it("passes on Nextly refusing the file itself, as the visitor's own error", async () => {
    const { ctx, store } = context(bucket);
    const mismatch = NextlyError.validation({
      errors: [{ path: "file", code: "FILE_CONTENT_MISMATCH", message: "no" }],
    });
    store.mockRejectedValueOnce(mismatch);
    expect(await thrown(() => upload(ctx))).toBe(mismatch);
    expect(uploadsStatus(ctx)).toMatchObject({ ok: true });
  });
});
