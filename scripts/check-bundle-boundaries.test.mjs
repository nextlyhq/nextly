/**
 * What keeps a heavy dependency where a published build is meant to keep it. Each case builds a
 * small package in a temporary directory: an entry, the chunks it loads, and the declarations it
 * publishes, with the dependency imported, bundled in, or absent.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AI_LIBRARIES,
  aiLibraryProblems,
  BOUNDARIES,
  boundaryProblems,
  eagerChunks,
  chunkGraph,
  isAILibrary,
  publishedEntries,
  siteBuiltFrom,
  specifiersOf,
  TEST_ENTRIES,
  testEntryProblems,
} from "./check-bundle-boundaries.mjs";

const ENGINE = {
  name: "engine",
  packageDir: "pkg",
  specifier: "engine",
  marker: "engine-wrapper",
  declarationDirs: ["pkg/dist"],
};

let base;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "bundle-boundaries-"));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Writes a package at `pkg` with the given dist files and an export map naming `index.mjs`. */
function pkg(files) {
  const write = (path, text) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  };
  write(
    "pkg/package.json",
    JSON.stringify({
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.mjs" },
      },
    })
  );
  for (const [path, text] of Object.entries(files))
    write(`pkg/dist/${path}`, text);
}

const CLEAN_TYPES = {
  "index.d.ts": "export declare function Chart(): unknown;\n",
};

describe("the chunks an entry loads before it renders", () => {
  it("follows static imports and stops at a dynamic one", () => {
    pkg({
      "index.mjs":
        'import "./shared.mjs"; export const load = () => import("./view.mjs");',
      "shared.mjs": 'export * from "./deep.mjs";',
      "deep.mjs": "export const deep = 1;",
      "view.mjs": 'import "./view-only.mjs";',
      "view-only.mjs": "",
    });
    const graph = chunkGraph(join(base, "pkg/dist"));
    expect([...eagerChunks(graph, ["index.mjs"])].sort()).toEqual([
      "deep.mjs",
      "index.mjs",
      "shared.mjs",
    ]);
  });

  it("throws on a static import of a chunk the dist does not hold, rather than reading less", () => {
    pkg({ "index.mjs": 'import "./gone.mjs";' });
    expect(() =>
      eagerChunks(chunkGraph(join(base, "pkg/dist")), ["index.mjs"])
    ).toThrow(/gone\.mjs/);
  });

  it("takes each entry from the export map, at any depth of conditions, and no declaration file", () => {
    expect(
      publishedEntries({
        ".": { types: "./dist/index.d.ts", import: "./dist/index.mjs" },
        "./lib/a": { node: { import: "./dist/lib/a.mjs" } },
        "./style.css": "./dist/styles/globals.css",
      })
    ).toEqual(["index.mjs", "lib/a.mjs"]);
  });
});

describe("a boundary", () => {
  it("holds when the dependency is imported only by a chunk a view loads lazily", () => {
    pkg({
      "index.mjs": 'export const load = () => import("./chart.mjs");',
      "chart.mjs": 'import { X } from "engine"; export { X };',
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([]);
  });

  it("holds when the dependency is bundled into a lazy chunk, found by its marker", () => {
    pkg({
      "index.mjs": 'export const load = () => import("./chart.mjs");',
      "chart.mjs": 'const c = "engine-wrapper";',
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([]);
  });

  it("fails when an entry statically reaches a chunk that imports the dependency", () => {
    pkg({
      "index.mjs": 'import "./shared.mjs";',
      "shared.mjs": 'import "engine/sub";',
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([
      expect.stringMatching(/^dist\/shared\.mjs carries the engine/),
    ]);
  });

  it("fails when the entry itself holds the bundled dependency", () => {
    pkg({ "index.mjs": 'const c = "engine-wrapper";', ...CLEAN_TYPES });
    expect(boundaryProblems(ENGINE, base)).toEqual([
      expect.stringMatching(/^dist\/index\.mjs carries the engine/),
    ]);
  });

  /* A check that only looked for the dependency in eager chunks would pass here and prove nothing. */
  it("fails when no chunk carries the dependency at all", () => {
    pkg({
      "index.mjs": 'export const load = () => import("./chart.mjs");',
      "chart.mjs": "",
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([
      expect.stringMatching(/no chunk of pkg\/dist carries the engine/),
    ]);
  });

  it("does not take a string that only mentions the specifier for an import of it", () => {
    pkg({
      "index.mjs":
        'const label = "engine"; export const load = () => import("./chart.mjs");',
      "chart.mjs": 'import "engine";',
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([]);
  });

  it.each([
    [
      "an import",
      'import type { Props } from "engine";\nexport declare const p: Props;\n',
    ],
    ["a re-export", 'export { type Props } from "engine/types";\n'],
    ["an import type", 'export declare const p: import("engine").Props;\n'],
  ])(
    "fails when a published declaration names the dependency through %s",
    (_, declaration) => {
      pkg({
        "index.mjs": 'export const load = () => import("./chart.mjs");',
        "chart.mjs": 'import "engine";',
        "index.d.ts": declaration,
      });
      expect(boundaryProblems(ENGINE, base)).toEqual([
        expect.stringMatching(/index\.d\.ts names engine/),
      ]);
    }
  );

  it("fails on an unbuilt package rather than finding nothing wrong", () => {
    pkg({});
    expect(boundaryProblems(ENGINE, base)).toEqual([
      expect.stringMatching(/is not built/),
    ]);
  });

  it("reads a declaration's import type form as a specifier", () => {
    expect([
      ...specifiersOf(
        'export declare const p: import("engine").Props;',
        "x.d.ts"
      ),
    ]).toEqual(["engine"]);
  });

  it("keeps the chart engine out of the admin's eager chunks and out of the admin's and the plugin SDK's types", () => {
    expect(BOUNDARIES).toContainEqual(
      expect.objectContaining({
        packageDir: "packages/admin",
        specifier: "recharts",
        declarationDirs: ["packages/admin/dist", "packages/plugin-sdk/dist"],
      })
    );
  });

  it("keeps the icon set out of the admin's eager chunks and out of the admin's and the plugin SDK's types", () => {
    expect(BOUNDARIES).toContainEqual(
      expect.objectContaining({
        packageDir: "packages/admin",
        specifier: "@nextlyhq/blocks-react",
        declarationDirs: ["packages/admin/dist", "packages/plugin-sdk/dist"],
      })
    );
  });
});

describe("a package's test entries", () => {
  const SPEC = {
    packageDir: "tpkg",
    entries: ["testing.mjs"],
    sources: ["src/testing.tsx"],
    aliases: { "@t/": "src/" },
  };

  /** Writes a package at `tpkg` publishing `index.mjs` and `testing.mjs`, with the files given. */
  function tpkg(files) {
    for (const [path, text] of Object.entries({
      "package.json": JSON.stringify({
        exports: {
          ".": { import: "./dist/index.mjs" },
          "./testing": { import: "./dist/testing.mjs" },
        },
      }),
      "dist/testing.mjs": "export const card = 1;\n",
      "src/testing.tsx": "export const card = 1;\n",
      ...files,
    })) {
      mkdirSync(dirname(join(base, "tpkg", path)), { recursive: true });
      writeFileSync(join(base, "tpkg", path), text);
    }
  }

  it("hold when no production entry or source reaches them", () => {
    tpkg({
      "dist/index.mjs": "export const a = 1;\n",
      "src/index.ts": "export const a = 1;\n",
    });
    expect(testEntryProblems(SPEC, base)).toEqual([]);
  });

  it("fail when a production entry loads one, statically or lazily", () => {
    tpkg({
      "dist/index.mjs":
        'import { card } from "./testing.mjs";\nexport { card };\n',
    });
    expect(testEntryProblems(SPEC, base)).toEqual([
      "dist/testing.mjs is for tests, and a production entry of tpkg loads it",
    ]);
    tpkg({
      "dist/index.mjs": 'export const load = () => import("./testing.mjs");\n',
    });
    expect(testEntryProblems(SPEC, base)).toHaveLength(1);
  });

  it("fail when production source imports one, by a relative path or an alias", () => {
    tpkg({
      "dist/index.mjs": "export const a = 1;\n",
      "src/index.ts": 'export { card } from "./testing";\n',
      "src/deep/view.tsx":
        'import { card } from "@t/testing";\nexport const v = card;\n',
    });
    expect(testEntryProblems(SPEC, base)).toEqual([
      "tpkg/src/deep/view.tsx imports @t/testing, which is for tests",
      "tpkg/src/index.ts imports ./testing, which is for tests",
    ]);
  });

  it("let a test import one", () => {
    tpkg({
      "dist/index.mjs": "export const a = 1;\n",
      "src/card.test.tsx": 'import { card } from "./testing";\n',
    });
    expect(testEntryProblems(SPEC, base)).toEqual([]);
  });

  it("fail on one that is not built, rather than finding nothing wrong", () => {
    tpkg({ "dist/index.mjs": "export const a = 1;\n" });
    rmSync(join(base, "tpkg/dist/testing.mjs"));
    expect(testEntryProblems(SPEC, base)).toEqual([
      "tpkg does not publish and build dist/testing.mjs, so nothing here is checked",
    ]);
  });

  it("are the admin's and the plugin SDK's test entries", () => {
    expect(TEST_ENTRIES.map(spec => [spec.packageDir, spec.entries])).toEqual([
      ["packages/admin", ["testing.mjs"]],
      ["packages/plugin-sdk", ["testing.mjs", "testing/admin.mjs"]],
    ]);
  });
});

describe("the AI libraries", () => {
  const write = (path, text) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  };
  const manifest = (dir, body) =>
    write(`${dir}/package.json`, JSON.stringify(body));

  /**
   * A checkout where core installs one adapter, the admin stands alone, a plugin no site is built
   * from declares nothing, and `@nextlyhq/ai` declares the SDK, installed with its marker.
   */
  function checkout() {
    manifest("packages/ai", {
      name: "@nextlyhq/ai",
      dependencies: { ai: "7.0.0", "@ai-sdk/openai": "4.0.0" },
    });
    manifest("packages/ai/node_modules/ai", { name: "ai", version: "7.0.0" });
    write(
      "packages/ai/node_modules/ai/dist/index.mjs",
      'const marker = Symbol.for("vercel.ai.error");\n'
    );
    manifest("packages/nextly", {
      name: "nextly",
      dependencies: { "@nextlyhq/adapter-x": "workspace:*", zod: "4.0.0" },
    });
    write(
      "packages/nextly/dist/index.mjs",
      'export const provides = ["ai"];\n'
    );
    write("packages/nextly/dist/index.d.mts", "export declare const a: 1;\n");
    manifest("packages/admin", { name: "@nextlyhq/admin" });
    write("packages/admin/dist/index.mjs", "export const admin = 1;\n");
    manifest("packages/adapter-x", { name: "@nextlyhq/adapter-x" });
    write("packages/adapter-x/dist/index.cjs", "module.exports = {};\n");
    manifest("packages/plugin-x", { name: "@nextlyhq/plugin-x" });
  }

  it('holds on a checkout that keeps them in @nextlyhq/ai, a string "ai" in core included', () => {
    checkout();
    expect(aiLibraryProblems(base)).toEqual([]);
  });

  it("reads what a site is built from out of the manifests: the roots and what they install", () => {
    const workspace = new Map([
      [
        "nextly",
        {
          dir: "packages/nextly",
          manifest: { dependencies: { "@nextlyhq/adapter-x": "*" } },
        },
      ],
      ["@nextlyhq/admin", { dir: "packages/admin", manifest: {} }],
      ["@nextlyhq/adapter-x", { dir: "packages/adapter-x", manifest: {} }],
      ["@nextlyhq/plugin-x", { dir: "packages/plugin-x", manifest: {} }],
    ]);
    expect(
      siteBuiltFrom(workspace, ["packages/nextly", "packages/admin"])
    ).toEqual(["packages/adapter-x", "packages/admin", "packages/nextly"]);
  });

  it("fails when a chunk of a package core installs requires an AI provider", () => {
    checkout();
    write(
      "packages/adapter-x/dist/index.cjs",
      'const { openai } = require("@ai-sdk/openai");\nmodule.exports = { openai };\n'
    );
    expect(aiLibraryProblems(base)).toEqual([
      "packages/adapter-x/dist/index.cjs imports @ai-sdk/openai",
    ]);
  });

  it.each([
    [
      "an import of a subpath",
      'import { stream } from "ai/rsc";\n',
      "imports ai/rsc",
    ],
    [
      "a dynamic import",
      'export const load = () => import("ai");\n',
      "imports ai",
    ],
    [
      "an import of @nextlyhq/ai",
      'export { ai } from "@nextlyhq/ai";\n',
      "imports @nextlyhq/ai",
    ],
    [
      "the SDK bundled in",
      'const tag = "vercel.ai.error";\n',
      'holds the AI SDK bundled in ("vercel.ai.error")',
    ],
  ])(
    "fails when the admin's chunk carries one through %s",
    (_, code, problem) => {
      checkout();
      write("packages/admin/dist/chunk.mjs", code);
      expect(aiLibraryProblems(base)).toEqual([
        `packages/admin/dist/chunk.mjs ${problem}`,
      ]);
    }
  );

  it("fails when a published declaration names one", () => {
    checkout();
    write(
      "packages/nextly/dist/index.d.mts",
      'export declare const m: import("@ai-sdk/provider").LanguageModelV3;\n'
    );
    expect(aiLibraryProblems(base)).toEqual([
      "packages/nextly/dist/index.d.mts imports @ai-sdk/provider",
    ]);
  });

  it("fails when another published package declares one, built or not, and passes a private one", () => {
    checkout();
    manifest("packages/plugin-x", {
      name: "@nextlyhq/plugin-x",
      peerDependencies: { ai: "7.0.0" },
    });
    manifest("packages/private-x", {
      name: "@nextlyhq/private-x",
      private: true,
      dependencies: { ai: "7.0.0" },
    });
    expect(aiLibraryProblems(base)).toEqual([
      "packages/plugin-x (@nextlyhq/plugin-x) declares ai in peerDependencies",
    ]);
  });

  it("fails when core installs @nextlyhq/ai, so every site would be built from it", () => {
    checkout();
    manifest("packages/nextly", {
      name: "nextly",
      dependencies: {
        "@nextlyhq/adapter-x": "workspace:*",
        "@nextlyhq/ai": "workspace:*",
      },
    });
    expect(aiLibraryProblems(base)).toEqual([
      "every site is built from packages/ai: packages/nextly or packages/admin installs it",
    ]);
  });

  it("fails on an unbuilt package a site is built from, rather than finding nothing wrong", () => {
    checkout();
    rmSync(join(base, "packages/adapter-x/dist"), { recursive: true });
    expect(aiLibraryProblems(base)).toEqual([
      "packages/adapter-x is not built: its dist holds no file to read",
    ]);
  });

  it("fails when its names or marker no longer match the SDK, rather than matching nothing", () => {
    checkout();
    write("packages/ai/node_modules/ai/dist/index.mjs", "export {};\n");
    expect(aiLibraryProblems(base)).toEqual([
      'ai as installed for packages/ai does not hold "vercel.ai.error": is it still the SDK\'s marker?',
    ]);
    manifest("packages/ai", { name: "@nextlyhq/ai", dependencies: {} });
    expect(aiLibraryProblems(base)).toEqual([
      "packages/ai does not declare ai: is it still the AI SDK's name?",
    ]);
  });

  it("names the SDK and its providers at any subpath, and no package that only starts with ai", () => {
    expect(
      ["ai", "ai/rsc", "@ai-sdk/openai", "@ai-sdk/provider-utils"].map(
        isAILibrary
      )
    ).toEqual([true, true, true, true]);
    expect(
      ["ai-utils", "aim", "@ai-sdkx/a", "@nextlyhq/ai"].map(isAILibrary)
    ).toEqual([false, false, false, false]);
  });

  it("keeps them in packages/ai, out of what core and the admin build every site from", () => {
    expect(AI_LIBRARIES).toEqual(
      expect.objectContaining({
        owner: "packages/ai",
        sdk: "ai",
        siteRoots: ["packages/nextly", "packages/admin"],
      })
    );
  });
});
