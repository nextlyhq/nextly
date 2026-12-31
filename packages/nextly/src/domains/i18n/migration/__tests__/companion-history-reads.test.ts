/**
 * How often the translation history reads each migration file. A Schema
 * Builder save reads the history whole, and every migration adds a file, so a
 * file read again on every save made each save slower than the one before it.
 * Each is read once while it stays the same settled file.
 */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every read of a file, by its path, through the modules' own `readFile`.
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

import { readCompanionHistory } from "../companion-history";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-companion-reads-"));
  reads.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const sqlReads = () => reads.filter(path => path.endsWith(".sql"));

/** Writes a migration file modified a minute ago: settled, as a file read is kept only once it is. */
function settled(name: string, text: string): void {
  writeFileSync(join(dir, name), text);
  const then = new Date(Date.now() - 60_000);
  utimesSync(join(dir, name), then, then);
}

describe("the migration files the translation history reads", () => {
  it("reads each once while it stays as it was, and a new one alone", async () => {
    settled("20260101_000000_000_a.sql", "-- a\nSELECT 1;\n");
    settled("20260102_000000_000_b.sql", "-- b\nSELECT 2;\n");

    await readCompanionHistory(dir);
    const first = sqlReads();
    expect(first).toHaveLength(2);
    await readCompanionHistory(dir);
    expect(sqlReads()).toEqual(first);

    settled("20260103_000000_000_c.sql", "-- c\nSELECT 3;\n");
    await readCompanionHistory(dir);
    expect(sqlReads()).toEqual([
      ...first,
      join(dir, "20260103_000000_000_c.sql"),
    ]);
  });
});
