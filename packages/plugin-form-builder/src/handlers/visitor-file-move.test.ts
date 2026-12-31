/**
 * The log's one line about moving visitors' files sent before they were
 * private: how many will move, or that they wait for private storage, and
 * nothing when none are left or when counting fails. The run it is said in
 * is never held up or failed by it.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { retentionCursorOf } from "./retention";
import {
  announceMove,
  freeMovedOriginals,
  moveMediaItem,
  moveWhereKept,
  type MoveDeps,
} from "./visitor-file-move";

function context(local: boolean) {
  const info = vi.fn();
  const warn = vi.fn();
  return {
    ctx: {
      self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
      logger: { info, warn, error: vi.fn(), debug: vi.fn() },
      files: {
        storageOf: () => ({ type: local ? "local" : "s3", local }),
      },
    } as unknown as Parameters<typeof announceMove>[0],
    info,
    warn,
  };
}

function deps(count: () => Promise<number>) {
  const counting = vi.fn(count);
  return {
    deps: {
      own: { count: counting },
      uploadsSlug: "form-uploads",
    } as unknown as MoveDeps,
    counting,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the line about files sent before files were private", () => {
  it("says how many will move, in the background", async () => {
    const { ctx, info, warn } = context(false);
    announceMove(ctx, deps(async () => 3).deps);
    await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
    expect(info.mock.calls[0]![0]).toContain(
      "3 visitors' files sent before files were private will move"
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("says they wait where the site cannot keep files privately", async () => {
    vi.stubEnv("VERCEL", "1");
    const { ctx, info, warn } = context(true);
    announceMove(ctx, deps(async () => 1).deps);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(warn.mock.calls[0]![0]).toContain(
      "1 visitor's file sent before files were private is still in the media library"
    );
    expect(info).not.toHaveBeenCalled();
  });

  it("says nothing when none are left, or when counting fails", async () => {
    const none = context(false);
    const counted = deps(async () => 0);
    announceMove(none.ctx, counted.deps);
    await vi.waitFor(() => expect(counted.counting).toHaveBeenCalled());
    const failing = context(false);
    announceMove(
      failing.ctx,
      deps(() => Promise.reject(new Error("no database at build"))).deps
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const { info, warn } of [none, failing]) {
      expect(info).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    }
  });
});

/** Records filtered and capped as the database reads them. */
function listed(
  rows: Array<Record<string, unknown>>,
  query: {
    where: Record<string, unknown>;
    pagination: { limit: number };
  }
) {
  const where = query.where as {
    media?: { equals: string };
    id?: { greater_than: string };
    movedFrom?: unknown;
  };
  const after = where.id?.greater_than;
  const data = rows
    .filter(() => where.movedFrom === undefined)
    .filter(
      row =>
        where.media?.equals === undefined || row.media === where.media.equals
    )
    .filter(row => after === undefined || String(row.id) > after)
    .slice(0, query.pagination.limit);
  return { data };
}

describe("moving a file many submissions hold", () => {
  it("points every holder at the copy, however many there are", async () => {
    const bytes = Buffer.from("%PDF-1.4\n%shared\n%%EOF\n");
    const holders = Array.from({ length: 620 }, (_, i) => ({
      id: String(i).padStart(4, "0"),
      media: "m1",
      submission: `s${i}`,
      form: "f1",
      field: "cv",
    }));
    const updateEntry = vi.fn(async () => ({}));
    const deps = {
      own: {
        listEntries: vi.fn(async (_slug: string, query: never) =>
          listed(holders, query)
        ),
        findEntryById: vi.fn(async () => ({ data: { cv: "m1" }, _rev: "1" })),
        count: vi.fn(async () => 0),
      },
      collections: { updateEntry },
      media: {
        findById: vi.fn(async () => ({
          filename: "cv.pdf",
          originalFilename: "cv.pdf",
          mimeType: "application/pdf",
          size: bytes.length,
        })),
        readBytes: vi.fn(async () => bytes),
        isInUse: vi.fn(async () => false),
        delete: vi.fn(async () => undefined),
      },
      files: {
        store: vi.fn(async () => ({ id: "f-copy" })),
        read: vi.fn(async () => ({ bytes })),
        delete: vi.fn(),
      },
      logger: { warn: vi.fn(), error: vi.fn() },
      uploadsSlug: "form-uploads",
      filesSlug: "form-files",
      submissionsSlug: "form-submissions",
      sendsSlug: "form-submission-sends",
      accepted: new Set(["application/pdf"]),
      maxSize: 1024,
    } as unknown as MoveDeps;

    await expect(moveMediaItem(deps, "m1")).resolves.toBe("moved");
    const recordWrites = updateEntry.mock.calls.filter(
      call => (call as unknown[])[0] === "form-uploads"
    ) as unknown[][];
    const pointed = new Set(
      recordWrites
        .filter(call => (call[2] as { file?: string }).file === "f-copy")
        .map(call => call[1])
    );
    expect(pointed.size).toBe(holders.length);
  });
});

const PDF = Buffer.from("%PDF-1.4\n%cv\n%%EOF\n");

/** A move's deps over `holders`, every other answer as given. */
function fakeMove(
  holders: Array<Record<string, unknown>>,
  options: {
    answers?: Record<string, unknown>;
    copyBytes?: Buffer;
    earlier?: string;
    inUse?: boolean;
  } = {}
) {
  const updateEntry = vi.fn(async () => ({}));
  const deleteFile = vi.fn(async () => undefined);
  const deleteMedia = vi.fn(async () => undefined);
  const deps = {
    own: {
      listEntries: vi.fn(async (slug: string, query: never) => {
        if (slug === "form-files") {
          return { data: options.earlier ? [{ id: options.earlier }] : [] };
        }
        return listed(holders, query);
      }),
      findEntryById: vi.fn(async () => ({
        data: options.answers ?? { cv: "m1" },
        _rev: "1",
      })),
      count: vi.fn(async () => 0),
    },
    collections: { updateEntry },
    media: {
      findById: vi.fn(async () => ({
        filename: "cv.pdf",
        originalFilename: "cv.pdf",
        mimeType: "application/pdf",
        size: PDF.length,
      })),
      readBytes: vi.fn(async () => PDF),
      isInUse: vi.fn(async () => options.inUse ?? false),
      delete: deleteMedia,
    },
    files: {
      store: vi.fn(async () => ({ id: "f-new" })),
      read: vi.fn(async () => ({ bytes: options.copyBytes ?? PDF })),
      delete: deleteFile,
    },
    logger: { warn: vi.fn(), error: vi.fn() },
    uploadsSlug: "form-uploads",
    filesSlug: "form-files",
    submissionsSlug: "form-submissions",
    sendsSlug: "form-submission-sends",
    jobs: { queue: vi.fn(async () => ({ id: "job" })) },
    accepted: new Set(["application/pdf"]),
    maxSize: 1024,
  } as unknown as MoveDeps;
  return { deps, updateEntry, deleteFile, deleteMedia };
}

describe("the media library, as the move reads and frees it", () => {
  it("asks as the plugin itself on every call, since a call naming nobody is a visitor's", async () => {
    const { deps } = fakeMove([{ id: "0001", media: "m1", submission: "s1" }]);
    await expect(moveMediaItem(deps, "m1")).resolves.toBe("moved");
    const system = { as: "system" };
    const media = vi.mocked(deps.media);
    expect(media.findById.mock.calls.length).toBeGreaterThan(0);
    for (const call of media.findById.mock.calls) {
      expect(call[1]).toEqual(system);
    }
    expect(media.readBytes.mock.calls.length).toBeGreaterThan(0);
    for (const call of media.readBytes.mock.calls) {
      expect(call[2]).toEqual(system);
    }
    expect(media.isInUse.mock.calls).toEqual([["m1", system]]);
    expect(media.delete.mock.calls).toEqual([["m1", system]]);
  });
});

describe("a file the move has already switched", () => {
  it("writes no answer again that names nothing to change", async () => {
    const { deps, updateEntry } = fakeMove(
      [{ id: "0001", media: "m1", file: "f-copy", submission: "s1" }],
      { answers: { cv: "f-copy", topics: ["design", "code"] }, inUse: true }
    );
    await expect(moveMediaItem(deps, "m1")).resolves.toBe("kept-in-use");
    expect(
      updateEntry.mock.calls.filter(
        call => (call as unknown[])[0] === "form-submissions"
      )
    ).toEqual([]);
  });
});

describe("a copy that no longer matches its original", () => {
  it("keeps both, deletes nothing and says so", async () => {
    const { deps, updateEntry, deleteFile, deleteMedia } = fakeMove(
      [{ id: "0001", media: "m1", submission: "s1" }],
      { earlier: "f-old", copyBytes: Buffer.from("other bytes") }
    );
    await expect(moveMediaItem(deps, "m1")).resolves.toBe("failed");
    expect(deleteFile).not.toHaveBeenCalled();
    expect(deleteMedia).not.toHaveBeenCalled();
    expect(updateEntry).not.toHaveBeenCalled();
    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.stringContaining("changed after it was copied"),
      expect.objectContaining({ mediaId: "m1", copy: "f-old" })
    );
  });
});

describe("the nightly pass over originals a move kept", () => {
  it("says where it stopped at its deadline, and carries on from there", async () => {
    const holders = Array.from({ length: 3 }, (_, i) => ({
      id: `000${i}`,
      media: `m${i}`,
      file: `f${i}`,
      submission: `s${i}`,
    }));
    const { deps } = fakeMove(holders, { inUse: true });
    const past = new Date(Date.now() - 1);
    await expect(freeMovedOriginals(deps, past)).resolves.toEqual({});
    const later = new Date(Date.now() + 60_000);
    await expect(freeMovedOriginals(deps, later, "0001")).resolves.toBe("done");
    const read = vi.mocked(deps.media.isInUse).mock.calls.map(call => call[0]);
    expect(read).toEqual(["m2"]);
    expect(
      retentionCursorOf({ uploadsDone: true, afterOriginal: "0001" })
    ).toEqual({
      uploadsDone: true,
      afterOriginal: "0001",
    });
  });
});

describe("a record naming an original the move already freed", () => {
  it("is pointed at the copy made of it, not left naming nothing", async () => {
    const { deps, updateEntry } = fakeMove(
      [{ id: "0009", media: "m1", submission: "s9" }],
      { earlier: "f-copy" }
    );
    vi.mocked(deps.media.findById).mockRejectedValue(
      NextlyError.notFound({ logContext: { mediaId: "m1" } })
    );
    await expect(moveMediaItem(deps, "m1")).resolves.toBe("moved");
    expect(deps.files.store).not.toHaveBeenCalled();
    expect(updateEntry).toHaveBeenCalledWith(
      "form-uploads",
      "0009",
      expect.objectContaining({ file: "f-copy" }),
      expect.anything()
    );
  });
});

describe("a move stopped at its deadline", () => {
  it("queues its continuation from where it stopped, once per place", async () => {
    const holders = Array.from({ length: 3 }, (_, i) => ({
      id: `000${i}`,
      media: `m${i}`,
      submission: `s${i}`,
    }));
    const { deps } = fakeMove(holders);
    // Each file takes a while: the deadline passes after the first.
    vi.mocked(deps.media.findById).mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
      return {
        filename: "cv.pdf",
        originalFilename: "cv.pdf",
        mimeType: "image/svg+xml",
        size: 10,
      } as never;
    });
    const ctx = {
      self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      files: { storageOf: () => ({ type: "s3", local: false }) },
    } as unknown as Parameters<typeof moveWhereKept>[0];
    await moveWhereKept(ctx, deps, new Date(Date.now() + 10));
    expect(deps.jobs.queue).toHaveBeenCalledWith({
      task: "form-builder:move-visitor-files",
      input: { after: "0000" },
      dedupeKey: "form-builder:move-visitor-files:0000",
    });
  });
});

describe("an original replaced since it was copied", () => {
  it("is kept with its copy, not deleted, when nothing else needs it", async () => {
    const { deps, deleteMedia } = fakeMove(
      [{ id: "0001", media: "m1", file: "f-copy", submission: "s1" }],
      { answers: { cv: "f-copy" }, copyBytes: Buffer.from("older bytes") }
    );
    await expect(moveMediaItem(deps, "m1")).resolves.toBe("kept-in-use");
    expect(deleteMedia).not.toHaveBeenCalled();
    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.stringContaining("changed after it was copied"),
      expect.objectContaining({ mediaId: "m1", copy: "f-copy" })
    );
  });
});

describe("a file that fails to move", () => {
  it("is logged and passed over, and the files after it still move", async () => {
    const holders = [
      { id: "0001", media: "m1", submission: "s1" },
      { id: "0002", media: "m2", submission: "s2" },
    ];
    const { deps } = fakeMove(holders);
    vi.mocked(deps.media.readBytes).mockImplementation(async (id: string) => {
      if (id === "m1") throw new Error("the store refused the read");
      return PDF;
    });
    const ctx = {
      self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      files: { storageOf: () => ({ type: "s3", local: false }) },
    } as unknown as Parameters<typeof moveWhereKept>[0];
    await moveWhereKept(ctx, deps, new Date(Date.now() + 60_000));
    const deleted = vi.mocked(deps.media.delete).mock.calls.map(c => c[0]);
    expect(deleted).toEqual(["m2"]);
    expect(deps.logger.error).toHaveBeenCalledWith(
      expect.stringContaining("could not be moved this time"),
      expect.objectContaining({ mediaId: "m1" })
    );
  });
});
