/**
 * The mark on the registry row updates Nextly's own start and upgrade make: it stands for one
 * object, and only core's own writers can set it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isJudgedByRun, judgedByRun } from "../judged-by-run";

/** The package's source tree. */
const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".."
);

/** Every product source file, tests left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" ? [] : sourceFiles(full);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test(-d)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}

describe("judgedByRun", () => {
  it("marks the update itself, leaving it as it is, and no copy of it", () => {
    const update = { fields: [] };
    expect(isJudgedByRun(update)).toBe(false);

    expect(judgedByRun(update)).toBe(update);

    expect(isJudgedByRun(update)).toBe(true);
    expect(Reflect.ownKeys(update)).toEqual(["fields"]);
    expect(isJudgedByRun({ ...update })).toBe(false);
  });

  it("is named only by the registry writers of a start and an upgrade, and by the check that reads it", () => {
    const naming = sourceFiles(SRC)
      .filter(file => readFileSync(file, "utf8").includes("judged-by-run"))
      .map(file => relative(SRC, file).split(sep).join("/"))
      .sort();

    // No index and no entry file is among them, so nothing a package entry exports reaches it.
    expect(naming).toEqual([
      "di/boot/builder-targets.ts",
      "domains/dynamic-collections/services/builder-workflow-refresh.ts",
      "domains/dynamic-collections/services/judged-by-run.ts",
      "domains/singles/services/single-registry-service.ts",
    ]);
    for (const file of naming) {
      expect(readFileSync(join(SRC, file), "utf8"), file).not.toMatch(
        /export\s[^;]*from\s+["'][^"']*judged-by-run["']/
      );
    }
  });
});
