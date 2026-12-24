/**
 * What importing `nextly` or `nextly/runtime` loads before any request runs.
 * A serverless instance imports one of them on every cold start, so neither
 * may bring code only another part of Nextly uses: the command line's prompt
 * library and program, a project template, the CSS parser the blocks engine's
 * style compiler is built on, or the blocks engine's root entry itself. Each
 * loads once code that needs it runs.
 *
 * Judged on the BUILT entries, resolved through this package's exports as an
 * app resolves them, each in a process of its own: a load hook records every
 * module Node loads, by URL, so nothing an entry reaches is missed. A module
 * is told apart by what is unambiguous in a bundled build: the package it
 * belongs to, or a templates folder. The controls load each area on purpose,
 * so an entry's clean list is not the hook seeing nothing.
 *
 * The blocks engine's `/format` and `/contrast` subpaths are allowed by name:
 * runtime-free, about a tenth of the engine, and read by core's own module-level
 * constants (the field catalog's binding kinds, the document limits the main
 * entry publishes), which are code that needs them at import. Which files they
 * load is read the same way, in a process of their own, so a new subpath, or
 * one of these starting to load the root, fails here.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/** Every module Node loads, by URL, importing `specifiers` in turn in a fresh process. */
function loadsOf(...specifiers: string[]): string[] {
  const script = `
    import { registerHooks } from "node:module";
    const loaded = [];
    registerHooks({
      load(url, context, nextLoad) {
        loaded.push(url);
        return nextLoad(url, context);
      },
    });
    for (const specifier of JSON.parse(process.env.ENTRY_LOADS_SPECIFIERS)) {
      await import(specifier);
    }
    process.stdout.write(JSON.stringify(loaded));
  `;
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "--no-warnings", "-e", script],
    {
      cwd: resolve(import.meta.dirname, "../.."),
      env: {
        ...process.env,
        ENTRY_LOADS_SPECIFIERS: JSON.stringify(specifiers),
      },
      encoding: "utf8",
    }
  );
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout) as string[];
}

/** A module of the blocks engine's own package, wherever pnpm placed it. */
const isBlocksEngine = (url: string): boolean =>
  /\/(?:packages|@nextlyhq)\/blocks-engine\/dist\//.test(url);

/** The blocks engine's files its runtime-free subpaths load. */
const SUBPATH_FILES = new Set(
  loadsOf(
    "@nextlyhq/blocks-engine/format",
    "@nextlyhq/blocks-engine/contrast"
  ).filter(isBlocksEngine)
);

/** The areas a request-serving entry must not load, each with how a module of it is told. */
const AREAS: ReadonlyArray<{
  area: string;
  belongs: (url: string) => boolean;
}> = [
  {
    // The program and its prompts: packages only the command line uses.
    area: "the command line",
    belongs: url =>
      /\/node_modules\/(?:@clack\/(?:prompts|core)|commander|sisteransi)\//.test(
        url
      ),
  },
  {
    area: "a project template",
    belongs: url =>
      /\/templates\//.test(url) || /\/create-nextly-app\//.test(url),
  },
  {
    // The CSS parser, which only the blocks engine's style compiler uses.
    area: "stylesheets",
    belongs: url => /\/node_modules\/css-tree\//.test(url),
  },
  {
    area: "the blocks engine",
    belongs: url => isBlocksEngine(url) && !SUBPATH_FILES.has(url),
  },
];

/** Each area an import loaded, with the first module of it. */
function areasLoaded(urls: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  for (const { area, belongs } of AREAS) {
    const first = urls.find(belongs);
    if (first !== undefined) found[area] = first;
  }
  return found;
}

describe("importing a request-serving entry", () => {
  it.each(["nextly", "nextly/runtime"])(
    "%s loads no command-line, template, stylesheet or blocks-engine module",
    entry => {
      expect(areasLoaded(loadsOf(entry))).toEqual({});
    },
    60_000
  );

  it("allows exactly the blocks engine's runtime-free subpaths, which load no root", () => {
    expect(SUBPATH_FILES.size).toBeGreaterThan(0);
    expect(
      [...SUBPATH_FILES].some(url => /\/dist\/index\.mjs$/.test(url))
    ).toBe(false);
  });

  it("sees each area when it does load: the controls", () => {
    // The blocks engine's root brings its own files and the CSS parser.
    const engine = areasLoaded(loadsOf("@nextlyhq/blocks-engine"));
    expect(Object.keys(engine).sort()).toEqual(
      ["stylesheets", "the blocks engine"].sort()
    );
    // The prompt library, as the command line loads it.
    expect(Object.keys(areasLoaded(loadsOf("@clack/prompts")))).toEqual([
      "the command line",
    ]);
  }, 60_000);
});
