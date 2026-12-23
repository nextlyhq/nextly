import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors";
import { EmailErrorCode } from "../errors";
import { resolveAttachments } from "../services/attachment-resolver";
import type {
  AttachmentMediaRecord,
  ResolveAttachmentsDeps,
} from "../services/attachment-resolver";

type DepsOverrides = Partial<ResolveAttachmentsDeps>;

function makeDeps(overrides?: DepsOverrides): ResolveAttachmentsDeps {
  return {
    limits: { maxCount: 10, maxTotalBytes: 20 * 1024 * 1024 },
    findMedia: vi.fn().mockResolvedValue({
      filename: "storage/invoice.pdf",
      originalFilename: "invoice.pdf",
      mimeType: "application/pdf",
    } satisfies AttachmentMediaRecord),
    readBytes: vi.fn().mockResolvedValue(Buffer.from("pdf-bytes")),
    ...overrides,
  };
}

describe("resolveAttachments", () => {
  it("returns [] for empty input", async () => {
    const deps = makeDeps();
    const result = await resolveAttachments([], deps);
    expect(result).toEqual([]);
    expect(deps.findMedia).not.toHaveBeenCalled();
  });

  it("resolves one attachment with media's originalFilename", async () => {
    const deps = makeDeps();
    const result = await resolveAttachments([{ mediaId: "m1" }], deps);
    expect(result).toEqual([
      {
        filename: "invoice.pdf",
        mimeType: "application/pdf",
        content: Buffer.from("pdf-bytes"),
      },
    ]);
  });

  it("uses input.filename when provided", async () => {
    const deps = makeDeps();
    const [a] = await resolveAttachments(
      [{ mediaId: "m1", filename: "custom.pdf" }],
      deps
    );
    expect(a.filename).toBe("custom.pdf");
  });

  it("throws COUNT_EXCEEDED when inputs > maxCount, before any I/O", async () => {
    const deps = makeDeps({ limits: { maxCount: 2, maxTotalBytes: 1e9 } });
    const inputs = Array.from({ length: 3 }, (_, i) => ({
      mediaId: `m${i}`,
    }));
    await expect(resolveAttachments(inputs, deps)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [{ code: EmailErrorCode.ATTACHMENT_COUNT_EXCEEDED }],
      },
    });
    expect(deps.findMedia).not.toHaveBeenCalled();
    expect(deps.readBytes).not.toHaveBeenCalled();
  });

  it("throws MEDIA_NOT_FOUND when findMedia returns null — readBytes not called", async () => {
    const deps = makeDeps({ findMedia: vi.fn().mockResolvedValue(null) });
    await expect(
      resolveAttachments([{ mediaId: "missing" }], deps)
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [{ code: EmailErrorCode.ATTACHMENT_MEDIA_NOT_FOUND }],
      },
    });
    expect(deps.readBytes).not.toHaveBeenCalled();
  });

  it("throws STORAGE_READ_FAILED when readBytes throws", async () => {
    const deps = makeDeps({
      readBytes: vi.fn().mockRejectedValue(new Error("disk gone")),
    });
    await expect(
      resolveAttachments([{ mediaId: "m1" }], deps)
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_STORAGE_READ_FAILED,
      },
    });
  });

  it("passes a typed NextlyError from readBytes through unwrapped", async () => {
    // A URL-backed fetch that exceeds the size cap raises a size-exceeded
    // validation error; it must surface as-is, not be re-wrapped as an opaque
    // storage-read failure (which is what local/S3 raw throws become).
    const deps = makeDeps({
      readBytes: vi.fn().mockRejectedValue(
        NextlyError.validation({
          errors: [
            {
              path: "attachments",
              code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED,
              message: "too big",
            },
          ],
        })
      ),
    });
    await expect(
      resolveAttachments([{ mediaId: "m1" }], deps)
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [{ code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED }],
      },
    });
  });

  it("wraps a non-validation NextlyError from readBytes as STORAGE_READ_FAILED", async () => {
    // A URL fetch that fails for a non-size reason (SSRF reject, timeout, a
    // relative-URL/missing-file error) must not leak its code/message to the
    // caller; only the size-exceeded validation error passes through.
    const deps = makeDeps({
      readBytes: vi
        .fn()
        .mockRejectedValue(
          NextlyError.internal({ logContext: { reason: "ssrf-reject" } })
        ),
    });
    await expect(
      resolveAttachments([{ mediaId: "m1" }], deps)
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_STORAGE_READ_FAILED,
      },
    });
  });

  it("throws SIZE_EXCEEDED when total bytes cross the cap", async () => {
    const big = Buffer.alloc(6 * 1024 * 1024); // 6 MiB each
    const deps = makeDeps({
      limits: { maxCount: 10, maxTotalBytes: 10 * 1024 * 1024 }, // 10 MiB
      readBytes: vi.fn().mockResolvedValue(big),
    });
    await expect(
      resolveAttachments([{ mediaId: "a" }, { mediaId: "b" }], deps)
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [{ code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED }],
      },
    });
  });

  it("stops at the first failing attachment — remaining not touched", async () => {
    const findMedia = vi
      .fn()
      .mockResolvedValueOnce({
        filename: "ok.bin",
        originalFilename: "ok.bin",
        mimeType: "application/octet-stream",
      })
      .mockResolvedValueOnce(null);
    const deps = makeDeps({ findMedia });
    await expect(
      resolveAttachments(
        [{ mediaId: "ok" }, { mediaId: "bad" }, { mediaId: "never-reached" }],
        deps
      )
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      publicData: {
        errors: [{ code: EmailErrorCode.ATTACHMENT_MEDIA_NOT_FOUND }],
      },
    });
    expect(findMedia).toHaveBeenCalledTimes(2);
  });

  describe("a collection's private file", () => {
    const file = { file: { collection: "claim-files", id: "f1" } };
    const stored = {
      filename: "claim.pdf",
      mimeType: "application/pdf",
      bytes: new Uint8Array(Buffer.from("private-bytes")),
    };

    it("reads it through readFile, by its own name and type", async () => {
      const readFile = vi.fn().mockResolvedValue(stored);
      const deps = makeDeps({ readFile });
      const result = await resolveAttachments(
        [file, { ...file, filename: "renamed.pdf" }],
        deps
      );
      expect(readFile).toHaveBeenCalledWith(file.file);
      expect(result).toEqual([
        {
          filename: "claim.pdf",
          mimeType: "application/pdf",
          content: Buffer.from("private-bytes"),
        },
        {
          filename: "renamed.pdf",
          mimeType: "application/pdf",
          content: Buffer.from("private-bytes"),
        },
      ]);
      expect(deps.findMedia).not.toHaveBeenCalled();
    });

    it("answers not found for one that is not there, not ready, or with no reader", async () => {
      for (const deps of [
        makeDeps({ readFile: vi.fn().mockResolvedValue(null) }),
        makeDeps({
          readFile: vi.fn().mockRejectedValue(NextlyError.notFound()),
        }),
        makeDeps(),
      ]) {
        await expect(resolveAttachments([file], deps)).rejects.toMatchObject({
          code: "VALIDATION_ERROR",
          publicData: {
            errors: [{ code: EmailErrorCode.ATTACHMENT_MEDIA_NOT_FOUND }],
          },
        });
      }
    });

    it("passes on a file over the email's size limit as size exceeded", async () => {
      const tooLarge = NextlyError.validation({
        errors: [
          {
            path: "attachments",
            code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED,
            message: "Attachment size exceeds the limit.",
          },
        ],
      });
      const deps = makeDeps({ readFile: vi.fn().mockRejectedValue(tooLarge) });
      await expect(resolveAttachments([file], deps)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [{ code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED }],
        },
      });
    });

    it("wraps a storage failure as STORAGE_READ_FAILED", async () => {
      const deps = makeDeps({
        readFile: vi.fn().mockRejectedValue(new Error("bucket gone")),
      });
      await expect(resolveAttachments([file], deps)).rejects.toMatchObject({
        code: "INTERNAL_ERROR",
        logContext: {
          emailAttachmentCode: EmailErrorCode.ATTACHMENT_STORAGE_READ_FAILED,
        },
      });
    });

    it("refuses a collection the send may not attach from, before reading anything", async () => {
      const readFile = vi.fn().mockResolvedValue(stored);
      const deps = makeDeps({
        readFile,
        fileCollections: new Set(["own-files"]),
      });
      await expect(
        resolveAttachments([{ mediaId: "m1" }, file], deps)
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [{ code: EmailErrorCode.ATTACHMENT_NOT_ALLOWED }],
        },
      });
      expect(readFile).not.toHaveBeenCalled();
      expect(deps.findMedia).not.toHaveBeenCalled();
      // Control: its own collection's file is read.
      await resolveAttachments(
        [{ file: { collection: "own-files", id: "f2" } }],
        deps
      );
      expect(readFile).toHaveBeenCalledTimes(1);
    });

    it("counts its bytes toward the total", async () => {
      const deps = makeDeps({
        limits: { maxCount: 10, maxTotalBytes: 5 },
        // A media file small enough, so only the private file's bytes count.
        readBytes: vi.fn().mockResolvedValue(Buffer.from("x")),
        readFile: vi.fn().mockResolvedValue(stored),
      });
      await expect(resolveAttachments([file], deps)).rejects.toMatchObject({
        publicData: {
          errors: [{ code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED }],
        },
      });
    });
  });
});
