/**
 * `nextly media make-thumbnails` as its run decides it, over an in-memory
 * media table and storage: it refuses without image processing, reads the
 * library a bounded page at a time however large it is, and says what it did
 * without a URL or a credential in any line.
 *
 * The real reads, writes and files are the integration test's
 * (`domains/media/__tests__/make-thumbnails.integration.test.ts`); here the
 * questions are the ones a fake answers exactly: how many rows each read asks
 * for, and what the run prints.
 */
import { describe, expect, it } from "vitest";

import {
  MAKE_THUMBNAILS_PAGE,
  runMakeThumbnails,
  type MakeThumbnailsDeps,
} from "../../../domains/media/make-thumbnails";

interface Row {
  id: string;
  filename: string;
  originalFilename: string | null;
  mimeType: string;
  size: number;
  thumbnail96Url: string | null;
  thumbnail320Url: string | null;
  mainColor: string | null;
}

type Where = {
  and?: Array<Record<string, unknown>>;
  or?: Array<Record<string, unknown>>;
};

/** Whether `row` meets one condition of the where clauses this run sends. */
function meets(row: Row, condition: Record<string, unknown>): boolean {
  if ("or" in condition) {
    return (condition.or as Record<string, unknown>[]).some(each =>
      meets(row, each)
    );
  }
  if ("and" in condition) {
    return (condition.and as Record<string, unknown>[]).every(each =>
      meets(row, each)
    );
  }
  const value = row[condition.column as keyof Row];
  switch (condition.op) {
    case "IS NULL":
      return value === null;
    case "LIKE":
      return String(value).startsWith(
        String(condition.value).replace(/%$/, "")
      );
    case ">":
      return String(value) > String(condition.value);
    case "=":
      return value === condition.value;
    default:
      throw new Error(`no fake for ${String(condition.op)}`);
  }
}

/**
 * A media table of `rows`, recording the limit every read asked for; holding
 * the row `lockFails` fails, as a lock wait that times out does.
 */
function table(rows: Row[], lockFails?: string) {
  const limits: Array<number | undefined> = [];
  const select = async <T>(
    _table: string,
    options: { where?: Where; limit?: number } = {}
  ): Promise<T[]> => {
    limits.push(options.limit);
    const found = rows
      .filter(row => (options.where ? meets(row, options.where) : true))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return (options.limit === undefined
      ? found
      : found.slice(0, options.limit)) as unknown as T[];
  };
  const adapter = {
    select,
    transaction: async <T>(
      work: (tx: {
        lockRow: (table: string, id: string) => Promise<void>;
        select: typeof select;
        update: (
          table: string,
          changes: Record<string, unknown>,
          where: Where
        ) => Promise<void>;
      }) => Promise<T>
    ) =>
      work({
        lockRow: async (_table, id) => {
          if (id === lockFails) throw new Error("Lock wait timeout exceeded");
        },
        select,
        update: async (_table, changes, where) => {
          for (const row of rows) {
            if (meets(row, where)) Object.assign(row, changes);
          }
        },
      }),
  };
  return { adapter, limits };
}

/** An image item with no admin thumbnails, `n` in id order. */
const older = (n: number): Row => ({
  id: `item-${String(n).padStart(4, "0")}`,
  filename: `2026/01/${n}-photo.jpg`,
  originalFilename: `photo-${n}.jpg`,
  mimeType: "image/jpeg",
  size: 10,
  thumbnail96Url: null,
  thumbnail320Url: null,
  mainColor: null,
});

const SECRET = "X-Amz-Signature=very-secret-signature";

/**
 * Deps over `rows`, with an image library that makes every part. An original
 * named in `contents` reads back as that word, which the fake library answers
 * by: `huge` is a 10,000 px square (100 megapixels), `unreadable` has no
 * header it can read, and `boom` throws while it is made.
 */
function depsOver(
  rows: Row[],
  options: {
    canProcess?: boolean;
    missing?: string;
    contents?: Record<string, "huge" | "unreadable" | "boom">;
    lockFails?: string;
  } = {}
) {
  const { adapter, limits } = table(rows, options.lockFails);
  const said: string[] = [];
  const deleted: string[] = [];
  const deps: MakeThumbnailsDeps = {
    adapter: adapter as unknown as MakeThumbnailsDeps["adapter"],
    storage: {
      // A signed address, as a hosted storage hands back.
      upload: async (_buffer, upload) => ({
        url: `https://bucket.example/${upload.filename}?${SECRET}`,
        path: `2026/01/${upload.filename}`,
      }),
      delete: async path => {
        deleted.push(path);
      },
    },
    source: {
      read: async path =>
        path === options.missing
          ? null
          : Buffer.from(options.contents?.[path] ?? "x"),
      getPublicUrl: path => `https://bucket.example/${path}?${SECRET}`,
    },
    images: {
      canProcess: async () => options.canProcess ?? true,
      getMetadata: async buffer =>
        buffer.toString() === "unreadable"
          ? null
          : {
              width: buffer.toString() === "huge" ? 10_000 : 100,
              height: buffer.toString() === "huge" ? 10_000 : 100,
              format: "jpeg",
              size: 1,
            },
      uploadDerivatives: async buffer => {
        if (buffer.toString() === "boom") throw new Error("pipeline failed");
        return {
          thumbnail: null,
          adminThumbnails: {
            96: {
              buffer: Buffer.from("96"),
              metadata: { width: 96, height: 96, format: "webp", size: 2 },
            },
            320: {
              buffer: Buffer.from("320"),
              metadata: { width: 100, height: 100, format: "webp", size: 3 },
            },
          },
          mainColor: "#336699",
          failed: [],
        };
      },
    },
    logger: { warn: () => undefined },
  };
  return {
    deps,
    limits,
    deleted,
    say: (line: string) => said.push(line),
    said,
  };
}

describe("nextly media make-thumbnails", () => {
  it("refuses to start without image processing, saying how to add it", async () => {
    const rows = [older(1)];
    const { deps, say, said } = depsOver(rows, { canProcess: false });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    expect(said.join("\n")).toMatch(/need the image library/);
    expect(said.join("\n")).toContain("npm install sharp");
    expect(rows[0].thumbnail96Url).toBeNull();
  });

  it("reads 250 items a bounded page at a time, and gives each its thumbnails", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => older(i + 1));
    const { deps, limits, say, said } = depsOver(rows);

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(0);
    // Every read of the library asks for one page at most; the per-item
    // reads inside the record's transaction ask for one row.
    const pageReads = limits.filter(limit => limit !== undefined);
    expect(pageReads.length).toBeGreaterThanOrEqual(250 / MAKE_THUMBNAILS_PAGE);
    expect(pageReads.every(limit => limit === MAKE_THUMBNAILS_PAGE)).toBe(true);
    expect(rows.every(row => row.thumbnail96Url && row.thumbnail320Url)).toBe(
      true
    );
    expect(said).toContain("Gave 250 image item(s) their admin thumbnails.");
  });

  it("counts with --dry-run, a page at a time, and changes nothing", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => older(i + 1));
    const { deps, limits, say, said } = depsOver(rows);

    const code = await runMakeThumbnails(deps, { dryRun: true, say });

    expect(code).toBe(0);
    expect(said.join("\n")).toMatch(
      /^120 image item\(s\) lack admin thumbnails/
    );
    expect(limits.every(limit => limit === MAKE_THUMBNAILS_PAGE)).toBe(true);
    expect(rows.every(row => row.thumbnail96Url === null)).toBe(true);
  });

  it("names an item it cannot do, goes on, ends 1, and prints no URL or credential", async () => {
    const rows = [older(1), older(2), older(3)];
    const { deps, say, said } = depsOver(rows, {
      missing: rows[1].filename,
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    const printed = said.join("\n");
    expect(printed).toContain("Gave 2 image item(s) their admin thumbnails.");
    expect(printed).toContain(
      "photo-2.jpg (item-0002): its file is missing from storage"
    );
    expect(printed).not.toContain("very-secret-signature");
    expect(printed).not.toMatch(/https?:\/\//);
    expect(rows[1].thumbnail96Url).toBeNull();
  });

  it("refuses an image past the pixel limit by its header, before making anything", async () => {
    const rows = [older(1), older(2)];
    let made = 0;
    const { deps, say, said } = depsOver(rows, {
      contents: { [rows[0].filename]: "huge" },
    });
    const makeOnce = deps.images.uploadDerivatives;
    deps.images.uploadDerivatives = async buffer => {
      made += 1;
      return makeOnce(buffer);
    };

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    expect(said.join("\n")).toContain(
      "photo-1.jpg (item-0001): it is past the image library's limit of 50000000 pixels"
    );
    // Only the image within the limit was decoded.
    expect(made).toBe(1);
    expect(rows[0].thumbnail96Url).toBeNull();
    expect(rows[1].thumbnail96Url).not.toBeNull();
  });

  it("names an image the library cannot read as skipped, goes on, and ends 0", async () => {
    const rows = [older(1), older(2)];
    const { deps, say, said } = depsOver(rows, {
      contents: { [rows[0].filename]: "unreadable" },
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    // No change to it lets a later run make it, so it fails no run.
    expect(code).toBe(0);
    const printed = said.join("\n");
    expect(said[0]).toBe(
      "Gave 1 image item(s) their admin thumbnails; 1 skipped (can't read)."
    );
    expect(printed).toContain(
      "1 item(s) are in a format the image library cannot read, and were skipped:"
    );
    expect(printed).toContain("  photo-1.jpg (item-0001)");
    expect(printed).not.toContain("could not be given thumbnails");
    expect(rows[0].thumbnail96Url).toBeNull();
    expect(rows[1].thumbnail96Url).not.toBeNull();
  });

  it("fails one item whose making throws, and goes on with the next", async () => {
    const rows = [older(1), older(2)];
    const { deps, say, said } = depsOver(rows, {
      contents: { [rows[0].filename]: "boom" },
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    expect(said.join("\n")).toContain(
      "photo-1.jpg (item-0001): its file could not be made into thumbnails"
    );
    expect(rows[1].thumbnail96Url).not.toBeNull();
  });

  it("fails one item its record cannot be written for, removes its files, and goes on", async () => {
    const rows = [older(1), older(2)];
    const { deps, deleted, say, said } = depsOver(rows, {
      lockFails: "item-0001",
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    expect(said.join("\n")).toContain(
      "photo-1.jpg (item-0001): its thumbnails could not be recorded in the database"
    );
    // Both files stored for it, removed, as no row names them.
    expect(deleted.sort()).toEqual([
      "2026/01/thumb_320_photo-1.webp",
      "2026/01/thumb_96_photo-1.webp",
    ]);
    expect(rows[0].thumbnail96Url).toBeNull();
    expect(rows[1].thumbnail96Url).not.toBeNull();
  });
});
