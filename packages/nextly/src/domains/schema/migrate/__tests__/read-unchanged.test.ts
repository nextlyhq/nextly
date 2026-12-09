/**
 * What a reader takes from a migration file is kept while the file stays as
 * it was: read again only once its size or change time differs, and answered
 * for a copy of the file that keeps its change time.
 */
import {
  cpSync,
  mkdtempSync,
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
    writeFileSync(file, "-- one");
    expect(await readUnchanged("test", file, lengthOf)).toBe(6);
    expect(await readUnchanged("test", file, lengthOf)).toBe(6);
    expect(reads).toBe(1);
  });

  it("is read again once rewritten at another size, or at the same size later", async () => {
    const file = join(dir, "0001_a.sql");
    writeFileSync(file, "-- one");
    await readUnchanged("test", file, lengthOf);

    writeFileSync(file, "-- three");
    expect(await readUnchanged("test", file, lengthOf)).toBe(8);

    const before = statSync(file);
    writeFileSync(file, "-- 3333");
    const later = new Date(before.mtimeMs + 5_000);
    utimesSync(file, later, later);
    expect(await readUnchanged("test", file, text => text)).toBe("-- 3333");
    expect(reads).toBe(2);
  });

  it("answers a copy that keeps its change time without reading it", async () => {
    const file = join(dir, "0001_a.sql");
    writeFileSync(file, "-- one");
    await readUnchanged("test", file, lengthOf);
    const copy = mkdtempSync(join(tmpdir(), "nextly-read-unchanged-copy-"));
    try {
      cpSync(file, join(copy, "0001_a.sql"), { preserveTimestamps: true });
      expect(
        await readUnchanged("test", join(copy, "0001_a.sql"), lengthOf)
      ).toBe(6);
      expect(reads).toBe(1);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("keeps each reader's answers apart", async () => {
    const file = join(dir, "0001_a.sql");
    writeFileSync(file, "-- one");
    expect(await readUnchanged("lengths", file, lengthOf)).toBe(6);
    expect(await readUnchanged("texts", file, text => text)).toBe("-- one");
  });
});
