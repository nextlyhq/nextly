/**
 * Taking back a post's unclaimed uploads, with the plugin's services stood
 * in for: only the uploads no submission claimed go, each file before its
 * record, and a record whose file could not be deleted stays for the nightly
 * pass to find. A file larger than its field takes is refused with the
 * field's limit named, in the page's language.
 *
 * Against a real database: `__tests__/form-provider-files.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import {
  discardUploads,
  storeVisitorFile,
  type VisitorUploadContext,
} from "./visitor-upload";
import { formBuilder } from "../plugin";
import { tooLargeMessage } from "../utils/upload-rules";
import { visitorWordsFor } from "../utils/visitor-words";

/** Upload records by file id, and the services over them. */
function services(
  records: { id: string; file: string; submission?: string }[],
  failing: ReadonlySet<string> = new Set()
) {
  const deleted: string[] = [];
  const kept = [...records];
  const ctx = {
    self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
    services: {
      ownCollections: {
        // Reads the query as the database would: by file id, and by whether
        // a submission holds the upload only where the query asks it.
        listEntries: vi.fn(
          async (
            _slug: string,
            query: {
              where: {
                file: { in: string[] };
                submission?: { exists?: boolean };
              };
            }
          ) => ({
            data: kept.filter(row => {
              const claimed = query.where.submission?.exists;
              return (
                query.where.file.in.includes(row.file) &&
                (claimed === undefined ||
                  (row.submission !== undefined) === claimed)
              );
            }),
          })
        ),
      },
      collections: {
        deleteEntry: vi.fn(async (_slug: string, id: string) => {
          deleted.push(`record:${id}`);
          kept.splice(
            kept.findIndex(row => row.id === id),
            1
          );
        }),
      },
    },
    files: {
      delete: vi.fn(async (_collection: string, id: string) => {
        if (failing.has(id)) throw new Error("storage is down");
        deleted.push(`file:${id}`);
      }),
    },
  };
  return { ctx: ctx as unknown as VisitorUploadContext, deleted, kept };
}

describe("taking back a post's uploads", () => {
  it("deletes each unclaimed upload's file, then its record", async () => {
    const { ctx, deleted, kept } = services([
      { id: "u1", file: "f1" },
      { id: "u2", file: "f2" },
    ]);
    await discardUploads(ctx, ["f1", "f2"]);

    expect(deleted).toEqual(["file:f1", "record:u1", "file:f2", "record:u2"]);
    expect(kept).toEqual([]);
  });

  it("leaves an upload a submission claimed, its file and its record", async () => {
    const { ctx, deleted, kept } = services([
      { id: "u1", file: "f1", submission: "s1" },
      { id: "u2", file: "f2" },
    ]);
    await discardUploads(ctx, ["f1", "f2"]);

    expect(deleted).toEqual(["file:f2", "record:u2"]);
    expect(kept.map(row => row.id)).toEqual(["u1"]);
  });

  it("keeps the record of a file it could not delete, and takes back the rest", async () => {
    const { ctx, deleted, kept } = services(
      [
        { id: "u1", file: "f1" },
        { id: "u2", file: "f2" },
      ],
      new Set(["f1"])
    );
    await discardUploads(ctx, ["f1", "f2"]);

    // The nightly pass finds the unclaimed record a day later and retries.
    expect(kept.map(row => row.id)).toEqual(["u1"]);
    expect(deleted).toEqual(["file:f2", "record:u2"]);
  });
});

describe("a stored file whose record cannot be written", () => {
  it("names the file in a warning when it cannot be deleted either, and fails as the write did", async () => {
    const warn = vi.fn();
    const recordFailure = new Error("database is down");
    const ctx = {
      self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
      logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      services: {
        collections: {
          createEntry: vi.fn(async () => {
            throw recordFailure;
          }),
        },
      },
      files: {
        storageOf: vi.fn(() => ({ type: "s3", local: false })),
        store: vi.fn(async () => ({
          id: "f9",
          filename: "cv.pdf",
          mimeType: "application/pdf",
          size: 10,
        })),
        delete: vi.fn(async () => {
          throw new Error("storage is down");
        }),
      },
    } as unknown as VisitorUploadContext;
    const { config } = formBuilder({});

    await expect(
      storeVisitorFile(ctx, config, {
        formId: "f1",
        field: { type: "file", name: "cv", accept: ".pdf" },
        file: new File(["%PDF-1.4"], "cv.pdf", { type: "application/pdf" }),
      })
    ).rejects.toBe(recordFailure);
    // Untracked by any upload record, so the warning is how it is found.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("could not be deleted"),
      expect.objectContaining({ fileId: "f9" })
    );
  });
});

describe("a file larger than its field takes", () => {
  const FOUR_MB = 4 * 1024 * 1024;
  const field = { type: "file" as const, name: "cv", maxFileSize: FOUR_MB };
  // Refused before anything is stored, so nothing of the context is read.
  const ctx = {} as VisitorUploadContext;
  const big = () =>
    new File([new Uint8Array(FOUR_MB + 1)], "cv.pdf", {
      type: "application/pdf",
    });

  it("is refused with the field's own limit named", async () => {
    const { config } = formBuilder({});
    expect(
      await storeVisitorFile(ctx, config, { formId: "f1", field, file: big() })
    ).toEqual({
      ok: false,
      code: "SIZE_EXCEEDED",
      message: "This file is too large. Please choose one up to 4 MB.",
    });
  });

  it("is refused in the page's language", async () => {
    const { config } = formBuilder({});
    const refused = await storeVisitorFile(ctx, config, {
      formId: "f1",
      field,
      file: big(),
      words: visitorWordsFor("es"),
    });
    expect(refused).toMatchObject({
      message:
        "Este archivo es demasiado grande. Selecciona uno de hasta 4 MB.",
    });
  });

  it("names the limit with the words a site gives", () => {
    const words = visitorWordsFor("en", {
      en: { fileTooLarge: "Files here go up to {size}." },
    });
    expect(tooLargeMessage(FOUR_MB, words)).toBe("Files here go up to 4 MB.");
  });
});
