/**
 * How often the history's line reads each snapshot. Every Schema Builder save
 * reads the line, and every migration adds a snapshot of the whole schema to
 * it, so a snapshot read again on every save made each save slower than the
 * one before it. Each is read once while it stays as it was, and again once it
 * changes.
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every read of a file, by its path, through the module's own `readFile`.
const reads = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: ((path: string, ...rest: unknown[]) => {
      reads.push(String(path));
      return (actual.readFile as (...args: unknown[]) => unknown)(
        path,
        ...rest
      );
    }) as typeof actual.readFile,
  };
});

import { unrecordedMerges } from "../history-line";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-history-reads-"));
  mkdirSync(join(dir, "meta"));
  reads.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const snapshotPath = (base: string) =>
  join(dir, "meta", `${base}.snapshot.json`);

/** A written migration and its snapshot, recording `parent`. */
function migration(base: string, parent: string | null, pad = ""): void {
  writeFileSync(join(dir, `${base}.sql`), "");
  writeFileSync(
    snapshotPath(base),
    JSON.stringify({
      version: 1,
      snapshot: { tables: [] },
      parent,
      migration: base,
      pad,
    })
  );
}

const snapshotReads = () => reads.filter(path => path.endsWith(".json"));

describe("the snapshots the history's line reads", () => {
  it("reads each once while it stays as it was", async () => {
    migration("20260101_000000_000_a", null);
    migration("20260102_000000_000_b", "20260101_000000_000_a");
    migration("20260103_000000_000_c", "20260102_000000_000_b");

    expect(await unrecordedMerges(dir)).toEqual([]);
    const first = snapshotReads();
    expect(first).toHaveLength(3);
    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(snapshotReads()).toEqual(first);

    // A migration added since is the only one read.
    migration("20260104_000000_000_d", "20260103_000000_000_c");
    expect(await unrecordedMerges(dir)).toEqual([]);
    expect(snapshotReads()).toEqual([
      ...first,
      snapshotPath("20260104_000000_000_d"),
    ]);
  });

  it("keeps what it read when the module is evaluated again, as next dev does on a rebuild", async () => {
    migration("20260101_000000_000_a", null);
    migration("20260102_000000_000_b", "20260101_000000_000_a");
    expect(await unrecordedMerges(dir)).toEqual([]);
    const first = snapshotReads();
    expect(first).toHaveLength(2);

    vi.resetModules();
    const again = await import("../history-line");
    expect(await again.unrecordedMerges(dir)).toEqual([]);
    expect(snapshotReads()).toEqual(first);
  });

  it("reads one again once it is rewritten, whatever its size", async () => {
    migration("20260101_000000_000_a", null);
    migration("20260102_000000_000_b", "20260101_000000_000_a");
    migration("20260103_000000_000_c", "20260102_000000_000_b");
    expect(await unrecordedMerges(dir)).toEqual([]);

    // Rewritten with another size: c now forks from a, beside b.
    migration("20260103_000000_000_c", "20260101_000000_000_a", "longer");
    const [forked] = await unrecordedMerges(dir);
    expect(forked?.migrations).toEqual([
      "20260102_000000_000_b",
      "20260103_000000_000_c",
    ]);

    // Rewritten at the same size, back onto b: told apart by its change time.
    const before = statSync(snapshotPath("20260103_000000_000_c"));
    migration("20260103_000000_000_c", "20260102_000000_000_b", "abcdef");
    expect(statSync(snapshotPath("20260103_000000_000_c")).size).toBe(
      before.size
    );
    const later = new Date(before.mtimeMs + 5_000);
    utimesSync(snapshotPath("20260103_000000_000_c"), later, later);
    expect(await unrecordedMerges(dir)).toEqual([]);
  });

  it("forgets a snapshot once its migration is gone", async () => {
    migration("20260101_000000_000_a", null);
    migration("20260102_000000_000_b", "20260101_000000_000_a");
    expect(await unrecordedMerges(dir)).toEqual([]);

    const removed = statSync(snapshotPath("20260102_000000_000_b"));
    rmSync(join(dir, "20260102_000000_000_b.sql"));
    rmSync(snapshotPath("20260102_000000_000_b"));
    expect(await unrecordedMerges(dir)).toEqual([]);

    // Written again under the same name, now beside a rather than after it,
    // at the removed file's size and change time: read anew, not answered
    // from what the removed file said. `null` is 19 characters shorter than
    // the parent's quoted name, which the padding makes up.
    migration("20260102_000000_000_b", null, "x".repeat(19));
    expect(statSync(snapshotPath("20260102_000000_000_b")).size).toBe(
      removed.size
    );
    utimesSync(
      snapshotPath("20260102_000000_000_b"),
      removed.atimeMs / 1000,
      removed.mtimeMs / 1000
    );
    expect(statSync(snapshotPath("20260102_000000_000_b")).mtimeMs).toBe(
      removed.mtimeMs
    );
    const [forked] = await unrecordedMerges(dir);
    expect(forked?.migrations).toEqual([
      "20260101_000000_000_a",
      "20260102_000000_000_b",
    ]);
  });
});
