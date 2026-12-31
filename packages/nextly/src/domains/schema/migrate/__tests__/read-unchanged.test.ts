/**
 * What a reader takes from a migration file is kept while the file is the same
 * file, unchanged and settled: read again once it is rewritten, at any size or
 * time; answered for a hard link to it, which is the same file; read anew for a
 * copy, which is not; and read every time while it was modified a moment ago.
 */
import {
  copyFileSync,
  linkSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readUnchanged } from "../read-unchanged";

let dir: string;
let reads: number;
const lengthOf = (text: string) => {
  reads += 1;
  return text.length;
};

/** Writes `text` to `file`, modified a minute ago: long settled. */
function settled(file: string, text: string, ago = 60_000): void {
  writeFileSync(file, text);
  // On a whole second, so two calls with the same `ago` in one test set the same time.
  const then = new Date(Math.floor((Date.now() - ago) / 1_000) * 1_000);
  utimesSync(file, then, then);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-read-unchanged-"));
  reads = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a migration file read through readUnchanged", () => {
  it("is read once while it stays as it was", async () => {
    const file = join(dir, "0001_a.sql");
    settled(file, "-- one");
    expect(await readUnchanged("test", file, lengthOf)).toBe(6);
    expect(await readUnchanged("test", file, lengthOf)).toBe(6);
    expect(reads).toBe(1);
  });

  it("is read again once rewritten, at another size or the same size", async () => {
    const file = join(dir, "0001_a.sql");
    settled(file, "-- one", 60_000);
    await readUnchanged("test", file, lengthOf);

    // Another size at the very same modification time.
    settled(file, "-- three", 60_000);
    expect(await readUnchanged("test", file, lengthOf)).toBe(8);

    settled(file, "-- thre3", 40_000);
    expect(await readUnchanged("test", file, text => text)).toBe("-- thre3");
    expect(reads).toBe(2);
  });

  it("answers a hard link to it without a read, and reads a copy anew", async () => {
    const file = join(dir, "0001_a.sql");
    settled(file, "-- one");
    await readUnchanged("test", file, lengthOf);
    const other = mkdtempSync(join(tmpdir(), "nextly-read-unchanged-other-"));
    try {
      linkSync(file, join(other, "0001_a.sql"));
      expect(
        await readUnchanged("test", join(other, "0001_a.sql"), lengthOf)
      ).toBe(6);
      expect(reads).toBe(1);

      // Another file of the same name, size and time: not the same file.
      copyFileSync(file, join(other, "0002_a.sql"));
      const { atime, mtime } = statSync(file);
      utimesSync(join(other, "0002_a.sql"), atime, mtime);
      await readUnchanged("test", join(other, "0002_a.sql"), lengthOf);
      expect(reads).toBe(2);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("is read again once renamed, though it is the same file", async () => {
    const file = join(dir, "0001_a.sql");
    settled(file, "-- one");
    await readUnchanged("test", file, text => `${text} as 0001_a`);
    renameSync(file, join(dir, "0002_a.sql"));
    await readUnchanged("test", join(dir, "0002_a.sql"), lengthOf);
    expect(reads).toBe(1);
  });

  it("is read every time while it was modified a moment ago", async () => {
    const file = join(dir, "0001_a.sql");
    writeFileSync(file, "-- one");
    await readUnchanged("test", file, lengthOf);
    await readUnchanged("test", file, lengthOf);
    expect(reads).toBe(2);
  });

  it("keeps each reader's answers apart", async () => {
    const file = join(dir, "0001_a.sql");
    settled(file, "-- one");
    expect(await readUnchanged("lengths", file, lengthOf)).toBe(6);
    expect(await readUnchanged("texts", file, text => text)).toBe("-- one");
  });
});
