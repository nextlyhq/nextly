/**
 * The installer leaves the process in one place: `usage-data/exit.ts`,
 * which sends the closing event and waits for it before exiting. A
 * `process.exit` anywhere else in the source would skip that wait, so the
 * source is read for one.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const EXIT = path.join(SRC, "usage-data", "exit.ts");

/** Every source file, tests left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" ? [] : sourceFiles(full);
    }
    return /\.(ts|mts|cts|js|mjs)$/.test(entry.name) ? [full] : [];
  });
}

/**
 * A call to `process.exit`, however it is spelled. The run's output wraps
 * `process.exit` (to write its JSON document first) without calling it, so
 * a call, not a mention, is what is looked for.
 */
const EXIT_CALL = /process\s*(?:\.\s*exit|\[\s*["'`]exit["'`]\s*\])\s*\(/;

describe("one exit path", () => {
  it("reads the source it means to: the exit itself is found", () => {
    expect(sourceFiles(SRC)).toContain(EXIT);
    expect(readFileSync(EXIT, "utf8")).toMatch(EXIT_CALL);
  });

  it("calls process.exit nowhere but usage-data/exit.ts", () => {
    const others = sourceFiles(SRC)
      .filter(file => file !== EXIT)
      .filter(file => {
        // Comments may name it; code may not.
        const code = readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/(^|[^:])\/\/.*$/gm, "$1");
        return EXIT_CALL.test(code);
      })
      .map(file => path.relative(SRC, file));
    expect(others).toEqual([]);
  });
});
