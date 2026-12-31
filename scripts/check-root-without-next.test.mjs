/**
 * The check that `nextly`'s root and `nextly/config` load without Next.js,
 * run against fixture packages built here: one whose root imports
 * `next/server`, one that reaches `next` through a module of its own, and a
 * config entry that imports nothing of Next.js. Each fixture has a `next`
 * installed beside it, which an ordinary import resolves, so a refusal comes
 * from the check's resolver and not from `next` being absent. The built
 * `nextly` itself is checked in CI, after the build, by running the script.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { checkWithoutNext, failures } from "./check-root-without-next.mjs";

const made = [];

afterEach(() => {
  while (made.length) rmSync(made.pop(), { recursive: true, force: true });
});

/** A package named `fixture-pkg` with these files, and a `next` installed beside it. */
function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "without-next-fixture-"));
  made.push(dir);
  const write = (path, text) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  write(
    "package.json",
    JSON.stringify({
      name: "fixture-pkg",
      type: "module",
      exports: { ".": "./index.mjs", "./config": "./config.mjs" },
    })
  );
  write(
    "node_modules/next/package.json",
    JSON.stringify({
      name: "next",
      type: "module",
      exports: { ".": "./index.js", "./server": "./server.js" },
    })
  );
  write("node_modules/next/index.js", "export default {};\n");
  write("node_modules/next/server.js", "export class NextResponse {}\n");
  write("config.mjs", "export const defineConfig = config => config;\n");
  for (const [path, text] of Object.entries(files)) write(path, text);
  return dir;
}

/** What an ordinary import of the fixture's entry does, with nothing refused. */
function plainImport(dir, file) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(join(dir, file))});`,
    ],
    { encoding: "utf8" }
  );
}

describe("loading an entry with Next.js unresolvable", () => {
  it("fails a root that imports next/server, naming the module and what it asked for", () => {
    const dir = fixture({
      "index.mjs": `import { NextResponse } from "next/server";\nexport const handler = () => new NextResponse();\n`,
    });
    // The fixture reaches the mechanism: with nothing refused, its `next` resolves.
    expect(plainImport(dir, "index.mjs").status).toBe(0);

    const results = checkWithoutNext({
      packageDir: dir,
      entries: ["fixture-pkg", "fixture-pkg/config"],
    });
    expect(failures(results, dir)).toEqual([
      `fixture-pkg loads Next.js: index.mjs imports "next/server"`,
    ]);
  });

  it("names the module that loaded Next.js when the entry reaches it through another", () => {
    const dir = fixture({
      "index.mjs": `export { cache } from "./lib/cache.mjs";\n`,
      "lib/cache.mjs": `import next from "next";\nexport const cache = next;\n`,
    });
    expect(plainImport(dir, "index.mjs").status).toBe(0);
    expect(
      failures(
        checkWithoutNext({ packageDir: dir, entries: ["fixture-pkg"] }),
        dir
      )
    ).toEqual([`fixture-pkg loads Next.js: lib/cache.mjs imports "next"`]);
  });

  it("fails an entry that asks for Next.js and catches the refusal, since asking is what is ruled out", () => {
    const dir = fixture({
      "index.mjs": `let next = null;\ntry {\n  next = await import("next");\n} catch {}\nexport const hasNext = next !== null;\n`,
    });
    expect(
      failures(
        checkWithoutNext({ packageDir: dir, entries: ["fixture-pkg"] }),
        dir
      )
    ).toEqual([`fixture-pkg loads Next.js: index.mjs imports "next"`]);
  });

  it("passes entries that never ask for Next.js", () => {
    const dir = fixture({
      "index.mjs": `export { defineConfig } from "./config.mjs";\n`,
    });
    const results = checkWithoutNext({
      packageDir: dir,
      entries: ["fixture-pkg", "fixture-pkg/config"],
    });
    expect(results.map(r => [r.entry, r.error, r.asked.length])).toEqual([
      ["fixture-pkg", null, 0],
      ["fixture-pkg/config", null, 0],
    ]);
    expect(failures(results, dir)).toEqual([]);
  });

  it("fails an entry that cannot be imported for another reason, rather than passing it", () => {
    const dir = fixture({ "index.mjs": `import "./missing.mjs";\n` });
    const [line] = failures(
      checkWithoutNext({ packageDir: dir, entries: ["fixture-pkg"] }),
      dir
    );
    expect(line).toMatch(/^fixture-pkg could not be imported: .*missing\.mjs/);
  });
});
