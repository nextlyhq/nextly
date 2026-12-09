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
  MAKE_THUMBNAILS_LISTED,
  MAKE_THUMBNAILS_PAGE,
  MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP,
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

/** How the database fails, and for which item. */
interface Faults {
  /**
   * Holding this item's row fails once, as a lock wait that times out while
   * another transaction holds it does; the next lock gets it.
   */
  lockFails?: string;
  /**
   * This item's transaction commits, and then its answer is lost, as when
   * the connection drops after the COMMIT reached the server.
   */
  commitLost?: string;
  /**
   * This item's COMMIT is still on its way when its answer is lost: a plain
   * read sees the row as it was, and the next lock on the row waits for the
   * commit, which then lands.
   */
  commitPending?: string;
  /** The database goes away at this item's lock: every read after fails. */
  downAt?: string;
}

/**
 * A media table of `rows`, recording the limit every read asked for, failing
 * as `faults` says.
 */
function table(rows: Row[], faults: Faults = {}) {
  const limits: Array<number | undefined> = [];
  let down = false;
  // Each lost answer is lost once, and the timed-out lock times out once:
  // the read after it gets through.
  let answerLost = false;
  let lockTimedOut = false;
  /** The pending commit's writes, landing when its row is next locked. */
  let pending: Array<() => void> = [];
  const select = async <T>(
    _table: string,
    options: { where?: Where; limit?: number } = {}
  ): Promise<T[]> => {
    if (down) throw new Error("Connection terminated unexpectedly");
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
    ) => {
      let locked: string | undefined;
      const losesAnswer = () =>
        !answerLost &&
        locked !== undefined &&
        (locked === faults.commitLost || locked === faults.commitPending);
      const result = await work({
        lockRow: async (_table, id) => {
          locked = id;
          if (id === faults.downAt) down = true;
          if (down || (id === faults.lockFails && !lockTimedOut)) {
            lockTimedOut ||= id === faults.lockFails;
            throw new Error("Lock wait timeout exceeded");
          }
          // The lock was held by the pending commit: it lands first.
          for (const land of pending) land();
          pending = [];
        },
        select,
        update: async (_table, changes, where) => {
          const write = () => {
            for (const row of rows) {
              if (meets(row, where)) Object.assign(row, changes);
            }
          };
          if (losesAnswer() && locked === faults.commitPending) {
            pending.push(write);
          } else write();
        },
      });
      if (losesAnswer()) {
        answerLost = true;
        throw new Error("Connection lost: The server closed the connection.");
      }
      return result;
    },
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
 * What an original reads back as, which the fake library answers by:
 * - `huge`: a 10,000 px square, 100 megapixels;
 * - `past-library-limit`: a header the library itself refuses as too large;
 * - `unreadable`: no header the library can read;
 * - `bad-header`: a header whose reading throws;
 * - `boom`: making it throws;
 * - `truncated`: a header that reads, and pixels that do not decode.
 */
type Contents =
  | "huge"
  | "past-library-limit"
  | "unreadable"
  | "bad-header"
  | "boom"
  | "truncated";

/**
 * Deps over `rows`, with an image library that makes every part. An original
 * named in `contents` reads back as that word (`Contents`); reading one for
 * which `readFails` answers true throws, as a storage that refuses does.
 */
function depsOver(
  rows: Row[],
  options: Faults & {
    canProcess?: boolean;
    missing?: string;
    contents?: Record<string, Contents>;
    readFails?: (path: string) => boolean;
  } = {}
) {
  const { adapter, limits } = table(rows, options);
  let reads = 0;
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
      read: async path => {
        reads += 1;
        if (options.readFails?.(path)) {
          throw new Error(
            `connect ECONNREFUSED https://bucket.example/?${SECRET}`
          );
        }
        return path === options.missing
          ? null
          : Buffer.from(options.contents?.[path] ?? "x");
      },
      getPublicUrl: path => `https://bucket.example/${path}?${SECRET}`,
    },
    images: {
      canProcess: async () => options.canProcess ?? true,
      getMetadata: async buffer => {
        const content = buffer.toString();
        // The image library's own words for a header past its limit.
        if (content === "past-library-limit") {
          throw new Error("Input image exceeds pixel limit");
        }
        if (content === "bad-header") {
          throw new Error("Input buffer contains unsupported image format");
        }
        if (content === "unreadable") return null;
        const side = content === "huge" ? 10_000 : 100;
        return { width: side, height: side, format: "jpeg", size: 1 };
      },
      uploadDerivatives: async buffer => {
        if (buffer.toString() === "boom") throw new Error("pipeline failed");
        // As the upload's maker answers a decode that fails: every part out.
        if (buffer.toString() === "truncated") {
          return {
            thumbnail: null,
            adminThumbnails: {},
            mainColor: null,
            failed: ["thumbnail", "thumbnail96", "thumbnail320", "mainColor"],
          };
        }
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
    reads: () => reads,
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

  it.each([
    {
      contents: "huge",
      kind: "over the pixel limit",
      reason: "it is over the 50 MP limit for thumbnails",
    },
    {
      contents: "past-library-limit",
      kind: "over the pixel limit",
      reason: "it is over the 50 MP limit for thumbnails",
    },
    {
      contents: "unreadable",
      kind: "can't read",
      reason: "its file is not an image the image library can read",
    },
    {
      contents: "bad-header",
      kind: "can't read",
      reason: "its file is not an image the image library can read",
    },
    {
      contents: "boom",
      kind: "can't decode",
      reason: "its file could not be decoded",
    },
    {
      contents: "truncated",
      kind: "can't decode",
      reason: "its file could not be decoded",
    },
  ] as const)(
    "skips an image whose file is $contents as $kind, goes on, and ends 0",
    async ({ contents, kind, reason }) => {
      const rows = [older(1), older(2)];
      const { deps, deleted, say, said } = depsOver(rows, {
        contents: { [rows[0].filename]: contents },
      });

      const code = await runMakeThumbnails(deps, { dryRun: false, say });

      // The same file would stop every later run, so it fails none.
      expect(code).toBe(0);
      expect(said[0]).toBe(
        `Gave 1 image item(s) their admin thumbnails; 1 skipped (${kind}).`
      );
      const printed = said.join("\n");
      expect(printed).toContain(`  photo-1.jpg (item-0001): ${reason}`);
      expect(printed).not.toContain("could not be given thumbnails");
      // Nothing was stored for it, so nothing is removed either.
      expect(deleted).toEqual([]);
      expect(rows[0].thumbnail96Url).toBeNull();
      expect(rows[1].thumbnail96Url).not.toBeNull();
    }
  );

  it("decodes no image past the pixel limit: it is refused by its header", async () => {
    const rows = [older(1), older(2)];
    let made = 0;
    const { deps, say } = depsOver(rows, {
      contents: { [rows[0].filename]: "huge" },
    });
    const makeOnce = deps.images.uploadDerivatives;
    deps.images.uploadDerivatives = async buffer => {
      made += 1;
      return makeOnce(buffer);
    };

    await runMakeThumbnails(deps, { dryRun: false, say });

    expect(made).toBe(1);
  });

  it("counts each kind of skip on the first line", async () => {
    const rows = [older(1), older(2), older(3), older(4), older(5)];
    const { deps, say, said } = depsOver(rows, {
      contents: {
        [rows[0].filename]: "unreadable",
        [rows[1].filename]: "huge",
        [rows[2].filename]: "truncated",
        [rows[3].filename]: "bad-header",
      },
    });

    await runMakeThumbnails(deps, { dryRun: false, say });

    expect(said[0]).toBe(
      "Gave 1 image item(s) their admin thumbnails; 4 skipped (2 can't read, 1 over the pixel limit, 1 can't decode)."
    );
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

  it("keeps the files a row names when its commit landed but the answer was lost", async () => {
    const rows = [older(1), older(2)];
    const { deps, deleted, say, said } = depsOver(rows, {
      commitLost: "item-0001",
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    // Read back, the row names both files: they stay, and it was made.
    expect(rows[0].thumbnail96Url).toMatch(/thumb_96_photo-1\.webp/);
    expect(rows[0].thumbnail320Url).toMatch(/thumb_320_photo-1\.webp/);
    expect(deleted).toEqual([]);
    expect(code).toBe(0);
    expect(said[0]).toBe("Gave 2 image item(s) their admin thumbnails.");
  });

  it("waits for a commit still on its way before deciding which files are unused", async () => {
    const rows = [older(1)];
    const { deps, deleted, say, said } = depsOver(rows, {
      commitPending: "item-0001",
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    // A plain read would see the row before the commit and remove both.
    expect(deleted).toEqual([]);
    expect(rows[0].thumbnail96Url).toMatch(/thumb_96_photo-1\.webp/);
    expect(code).toBe(0);
    expect(said[0]).toBe("Gave 1 image item(s) their admin thumbnails.");
  });

  it("keeps every file made for an item whose row cannot be read back", async () => {
    const rows = [older(1)];
    const { deps, deleted, say, said } = depsOver(rows, {
      downAt: "item-0001",
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    // Whether the row names them is unknown: a file no row names costs
    // storage, one removed that a row names breaks the item.
    expect(deleted).toEqual([]);
    expect(code).toBe(1);
    expect(said.join("\n")).toContain(
      "photo-1.jpg (item-0001): its thumbnails could not be recorded in the database"
    );
  });

  it("counts with --dry-run without the image library, says a real run needs it, and ends 0", async () => {
    const rows = [older(1), older(2)];
    const { deps, say, said } = depsOver(rows, { canProcess: false });

    const code = await runMakeThumbnails(deps, { dryRun: true, say });

    expect(code).toBe(0);
    expect(said[0]).toMatch(/^2 image item\(s\) lack admin thumbnails/);
    expect(said.join("\n")).toContain("npm install sharp");
  });

  it("stops once storage reads fail 20 times in a row, saying the storage looks misconfigured", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => older(i + 1));
    const { deps, reads, say, said } = depsOver(rows, {
      readFails: () => true,
    });

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    expect(reads()).toBe(MAKE_THUMBNAILS_STORAGE_FAILURES_TO_STOP);
    const printed = said.join("\n");
    expect(printed).toMatch(/storage looks misconfigured/);
    expect(printed).not.toContain("very-secret-signature");
  });

  it("does not stop for storage reads that fail with a read that works between them", async () => {
    const rows = Array.from({ length: 39 }, (_, i) => older(i + 1));
    const works = rows[19].filename;
    const { deps, reads, say, said } = depsOver(rows, {
      readFails: path => path !== works,
    });

    await runMakeThumbnails(deps, { dryRun: false, say });

    expect(reads()).toBe(39);
    expect(said[0]).toBe("Gave 1 image item(s) their admin thumbnails.");
    expect(said.join("\n")).not.toMatch(/misconfigured/);
  });

  it("prints the first 50 items it could not do, and counts the rest", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => older(i + 1));
    const { deps, say, said } = depsOver(rows);
    // A file missing is not a storage that refuses: the run goes on.
    deps.source.read = async () => null;

    const code = await runMakeThumbnails(deps, { dryRun: false, say });

    expect(code).toBe(1);
    const listed = said.filter(line =>
      line.endsWith(": its file is missing from storage")
    );
    expect(listed).toHaveLength(MAKE_THUMBNAILS_LISTED);
    expect(said).toContain("  and 10 more");
  });

  it("prints a name with no control character in it", async () => {
    const rows = [
      {
        ...older(1),
        originalFilename: "\u001b[2J\u001b]0;pwned\u0007red\u009b.jpg",
      },
    ];
    const { deps, say, said } = depsOver(rows, { missing: rows[0].filename });

    await runMakeThumbnails(deps, { dryRun: false, say });

    const printed = said.join("\n");
    expect(printed).toContain("[2J]0;pwnedred.jpg (item-0001)");
    expect(
      Array.from(printed).some(character => {
        const code = character.codePointAt(0) ?? 0;
        return (
          (code < 0x20 && character !== "\n") || (code >= 0x7f && code <= 0x9f)
        );
      })
    ).toBe(false);
  });
});
