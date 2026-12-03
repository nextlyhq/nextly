/**
 * The log's one line about moving visitors' files sent before they were
 * private: how many will move, or that they wait for private storage, and
 * nothing when none are left or when counting fails. The run it is said in
 * is never held up or failed by it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  announceMove,
  moveMediaItem,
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
      row => where.media === undefined || row.media === where.media.equals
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
