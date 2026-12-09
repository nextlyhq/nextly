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
  BOUNDARIES,
  boundaryProblems,
  eagerChunks,
  chunkGraph,
  NEVER_SHIPPED,
  neverShippedProblems,
  publishedEntries,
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

  /* The bundler may put a lazy loader in a chunk an entry loads up front; calling it is what loads the dependency. */
  it("holds when a chunk an entry loads up front reaches the dependency only through import()", () => {
    pkg({
      "index.mjs": 'import { load } from "./loader.mjs"; export { load };',
      "loader.mjs":
        'async function load() { return (await import("engine/icons")).set; } export { load };',
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([]);
  });

  it("fails when a chunk an entry loads up front imports the dependency as well as loading it lazily", () => {
    pkg({
      "index.mjs": 'import "./loader.mjs";',
      "loader.mjs":
        'import { X } from "engine"; export const load = () => import("engine/icons"); export { X };',
      ...CLEAN_TYPES,
    });
    expect(boundaryProblems(ENGINE, base)).toEqual([
      expect.stringMatching(/^dist\/loader\.mjs carries the engine/),
    ]);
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

describe("a dependency that is never shipped", () => {
  const SENDER = {
    name: "sender",
    packageDirs: ["apkg", "bpkg"],
    specifier: "@acme/sender",
    marker: "ingest.example.com",
    markerHome: "sender/dist",
  };

  /** Writes `files` under `base`, each path relative to it. */
  function files(entries) {
    for (const [path, text] of Object.entries(entries)) {
      mkdirSync(dirname(join(base, path)), { recursive: true });
      writeFileSync(join(base, path), text);
    }
  }

  /** The sender's own build, holding its marker, and two clean packages. */
  function clean(extra = {}) {
    files({
      "sender/dist/index.mjs":
        'const ENDPOINT = "https://ingest.example.com/";\n',
      "apkg/dist/index.mjs":
        'export const load = () => import("./view.mjs");\n',
      "apkg/dist/view.mjs": "export const view = 1;\n",
      "apkg/dist/index.d.ts": "export declare const load: () => unknown;\n",
      "bpkg/dist/index.js": "export const b = 1;\n",
      ...extra,
    });
  }

  it("holds when no chunk or declaration of either package carries it", () => {
    clean();
    expect(neverShippedProblems(SENDER, base)).toEqual([]);
  });

  /* The other boundaries allow a lazy chunk: this one must not. */
  it("fails on a chunk loaded only lazily that holds its marker", () => {
    clean({ "apkg/dist/view.mjs": 'fetch("https://ingest.example.com/");\n' });
    expect(neverShippedProblems(SENDER, base)).toEqual([
      "apkg/dist/view.mjs carries the sender (@acme/sender), which no browser bundle may ship",
    ]);
  });

  it.each([
    ["a static import", 'import { send } from "@acme/sender";\n'],
    [
      "a dynamic import",
      'export const s = () => import("@acme/sender/usage");\n',
    ],
  ])("fails on a chunk that names it through %s", (_, code) => {
    clean({ "bpkg/dist/chunk-x.js": code });
    expect(neverShippedProblems(SENDER, base)).toEqual([
      expect.stringMatching(/^bpkg\/dist\/chunk-x\.js carries the sender/),
    ]);
  });

  it("fails on a published declaration that names it", () => {
    clean({
      "apkg/dist/index.d.ts":
        'export declare const s: import("@acme/sender").Sender;\n',
    });
    expect(neverShippedProblems(SENDER, base)).toEqual([
      "apkg/dist/index.d.ts names @acme/sender, so a published type reaches the sender",
    ]);
  });

  it("does not take a string that only mentions the specifier for an import of it", () => {
    clean({ "apkg/dist/view.mjs": 'const label = "@acme/sender";\n' });
    expect(neverShippedProblems(SENDER, base)).toEqual([]);
  });

  /* Without this control a renamed endpoint would make every check above pass on anything. */
  it("fails when the sender's own build no longer holds the marker", () => {
    clean({
      "sender/dist/index.mjs":
        'const ENDPOINT = "https://moved.example.com/";\n',
    });
    expect(neverShippedProblems(SENDER, base)).toEqual([
      expect.stringMatching(
        /no file under sender\/dist holds "ingest\.example\.com"/
      ),
    ]);
  });

  it("fails on a package with no built chunks, rather than finding nothing wrong", () => {
    clean();
    rmSync(join(base, "bpkg/dist"), { recursive: true });
    expect(neverShippedProblems(SENDER, base)).toEqual([
      "bpkg/dist holds no chunk: is it built?",
    ]);
  });

  it("keeps the usage-data sender out of everything the admin, the UI kit and the plugin SDK ship", () => {
    expect(NEVER_SHIPPED).toContainEqual({
      name: "usage-data sender",
      packageDirs: ["packages/admin", "packages/ui", "packages/plugin-sdk"],
      specifier: "@nextlyhq/telemetry",
      marker: "telemetry.nextlyhq.com",
      markerHome: "packages/telemetry/dist",
    });
  });
});
