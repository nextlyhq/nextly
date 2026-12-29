/**
 * What the check of nextly's bundled packages reads, each case on a small package made for it. The
 * real package is checked in CI, packed as a release packs it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bundledPackages,
  helpProblems,
  noticeProblems,
  PARSER,
  typeProblems,
} from "./check-bundled-packages.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bundled-packages-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function files(byPath) {
  for (const [path, text] of Object.entries(byPath)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const pathOf = name =>
  `../../node_modules/.pnpm/x@1.0.0/node_modules/${name}/lib/index.js`;
const module = name => `// ${pathOf(name)}\ncode();\n`;
const NOTICES =
  "Packages: parser\n\n----\n\nparser@1.2.3 (MIT)\n\nIts licence\n";

it("reads the bundled packages from the bundler's line above each module", () => {
  const code = `${module("a")}${module("@s/b")}// src/own.ts\nconst text = "node_modules/c/x.js";\n// as node_modules/d/x.js does\n`;
  expect([...bundledPackages(code)]).toEqual(["a", "@s/b"]);
});

it("reads them where the bundler writes each module as a region", () => {
  const code = `//#region ${pathOf("a")}\ncode();\n//#endregion\n//#region src/own.ts\n`;
  expect([...bundledPackages(code)]).toEqual(["a"]);
});

describe("the licences", () => {
  it("hold when each bundled package has one", () => {
    files({
      "dist/a.mjs": module("parser"),
      "dist/THIRD-PARTY-NOTICES": NOTICES,
    });
    expect(noticeProblems(dir, "parser")).toEqual([]);
  });

  it("fail for a package that is bundled and not named", () => {
    files({
      "dist/a.mjs": module("parser"),
      "dist/deep/b.mjs": module("other"),
      "dist/THIRD-PARTY-NOTICES": NOTICES,
    });
    expect(noticeProblems(dir, "parser")).toEqual([
      expect.stringMatching(/no licence of other,/),
    ]);
  });

  it("fail when the file is not in the package", () => {
    files({ "dist/a.mjs": module("parser") });
    expect(noticeProblems(dir, "parser")).toEqual([
      "the package holds no dist/THIRD-PARTY-NOTICES",
    ]);
  });

  it("fail when no chunk names its modules, rather than finding nothing to miss", () => {
    files({
      "dist/a.mjs": "code();",
      "dist/THIRD-PARTY-NOTICES": NOTICES,
    });
    expect(noticeProblems(dir, "parser")).toEqual([
      expect.stringMatching(/no chunk names a module of parser/),
    ]);
  });
});

describe("the published types", () => {
  const manifest = JSON.stringify({
    name: "pkg",
    dependencies: { "@s/dep": "1" },
    peerDependencies: { react: "19" },
    devDependencies: { "@types/mdast": "4", tool: "1" },
  });

  it("may name the package, what it installs, its peers and Node", () => {
    files({
      "package.json": manifest,
      "dist/a.d.mts":
        'import type { A } from "@s/dep/sub";\nimport type { B } from "react";\nimport type { C } from "node:fs";\nimport type { D } from "pkg/other";\nimport type { E } from "./b.mjs";\n',
    });
    expect(typeProblems(dir)).toEqual([]);
  });

  it.each([
    ["an import", 'import type { Root } from "mdast";\n'],
    ["an import type", 'export declare const a: import("mdast").Root;\n'],
  ])("fail for a package a site does not have, through %s", (_, text) => {
    files({ "package.json": manifest, "dist/a.d.mts": text });
    expect(typeProblems(dir)).toEqual([
      "dist/a.d.mts names mdast, which a site does not have",
    ]);
  });

  it("fail when there are none to read", () => {
    files({ "package.json": manifest });
    expect(typeProblems(dir)).toEqual([
      "the package holds no declaration file",
    ]);
  });
});

describe("nextly --help", () => {
  const cli = (code, parser = `export const token = "${PARSER.marker}";`) =>
    files({
      "package.json": JSON.stringify({
        type: "module",
        bin: { nextly: "./dist/cli.mjs" },
      }),
      "dist/cli.mjs": code,
      "dist/parser.mjs": parser,
    });

  it("holds when the parser is there and only another command loads it", () => {
    cli(
      'if (!process.argv.includes("--help")) await import("./parser.mjs"); console.log("help");'
    );
    expect(helpProblems(dir)).toEqual([]);
  });

  it("fails when help loads it, however late", () => {
    cli('await import("./parser.mjs"); console.log("help");');
    expect(helpProblems(dir)).toEqual([
      expect.stringMatching(/loads the Markdown parser \(.*parser\.mjs\)$/),
    ]);
  });

  it("fails when the command does", () => {
    cli("process.exit(3);");
    expect(helpProblems(dir)).toEqual(["nextly --help ended with 3"]);
  });
});
