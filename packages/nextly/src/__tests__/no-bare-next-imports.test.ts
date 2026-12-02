/**
 * No source file of nextly imports a `next/*` subpath by its bare name.
 *
 * A project made by the installer lists `nextly` in `serverExternalPackages`,
 * so Node's ESM loader, not Next's bundler, resolves the `next/*` names in
 * nextly's built files. `next` declares no `exports`, so Node finds a subpath
 * only by its file name: a bare `next/headers` fails there with
 * `ERR_MODULE_NOT_FOUND`, though it works in a project that bundles nextly.
 * Runtime code loads `next/*` through `loadNextModule` (`runtime/next-api.ts`),
 * which Node's CommonJS resolver answers and bundlers leave alone. The `.js`
 * name also resolves under Node, but sends Turbopack into Next internals that
 * are not on disk, so it is kept to code Next.js loads in Node itself (the
 * `nextly/next` entry). This check flags only the bare names, which fail
 * wherever nextly is server-external.
 *
 * Each file is parsed by esbuild with every import left external, so a
 * type-only import (erased in the build) and a `createRequire` call (not an
 * ESM import) are not counted, and comments are never read as imports.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Test files, type tests, declarations and fixtures never ship. */
const NOT_SHIPPED =
  /(^|\/)(__tests__|__fixtures__|fixtures)\/|\.(test|spec|test-d)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.[cm]?[jt]sx?$/.test(entry.name)) return [];
    const rel = relative(srcDir, path).split(sep).join("/");
    return NOT_SHIPPED.test(rel) ? [] : [path];
  });
}

/** A `next/<subpath>` named without the file extension Node needs. */
function isBareNextSubpath(specifier: string): boolean {
  return /^next\/./.test(specifier) && !/\.[cm]?js$/.test(specifier);
}

describe("isBareNextSubpath", () => {
  it.each([
    ["next/headers", true],
    ["next/navigation", true],
    ["next/dist/server/request/draft-mode", true],
    ["next/headers.js", false],
    ["next/dist/shared/lib/router/utils/path-match.js", false],
    ["next", false],
    ["nextly/runtime", false],
    ["next-intl/server", false],
  ])("%s → %s", (specifier, bare) => {
    expect(isBareNextSubpath(specifier)).toBe(bare);
  });
});

/** What a scan of `files`, each named from `dir`, read and found. */
async function scan(
  dir: string,
  files: string[]
): Promise<{ read: string[]; found: string[] }> {
  const { metafile } = await build({
    entryPoints: files,
    absWorkingDir: dir,
    bundle: true,
    write: false,
    metafile: true,
    outdir: "out",
    format: "esm",
    platform: "node",
    logLevel: "silent",
    plugins: [
      {
        name: "every-import-external",
        setup(b) {
          b.onResolve({ filter: /.*/ }, args =>
            args.kind === "entry-point"
              ? undefined
              : { path: args.path, external: true }
          );
        },
      },
    ],
  });
  const inputs = Object.entries(metafile.inputs).map(
    ([file, input]) => [file.split(sep).join("/"), input] as const
  );
  return {
    read: inputs.map(([file]) => file),
    found: inputs.flatMap(([file, input]) =>
      input.imports
        .filter(
          i =>
            (i.kind === "import-statement" || i.kind === "dynamic-import") &&
            isBareNextSubpath(i.path)
        )
        .map(i => `${file}: ${i.kind} "${i.path}"`)
    ),
  };
}

describe("the scan", () => {
  it("finds bare next/* imports, static and dynamic, and nothing else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "no-bare-next-imports-"));
    try {
      const sources: Record<string, string> = {
        "static.ts": [
          'import { headers } from "next/headers";',
          "export const h = headers;",
        ].join("\n"),
        "dynamic.ts": 'export const load = () => import("next/navigation");',
        "suffixed.ts": 'export const load = () => import("next/headers.js");',
        "type-only.ts": [
          'import type { NextRequest } from "next/server";',
          "export type R = NextRequest;",
        ].join("\n"),
        "commented.ts": [
          '// import { cookies } from "next/headers";',
          "export const x = 1;",
        ].join("\n"),
      };
      for (const [file, text] of Object.entries(sources)) {
        writeFileSync(join(dir, file), text);
      }
      const { found } = await scan(
        dir,
        Object.keys(sources).map(file => join(dir, file))
      );
      expect(found.sort()).toEqual([
        'dynamic.ts: dynamic-import "next/navigation"',
        'static.ts: import-statement "next/headers"',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("nextly's runtime code", () => {
  it("imports no next/* subpath by its bare name", async () => {
    const { read, found } = await scan(srcDir, sourceFiles(srcDir));

    // The files that load Next's request helpers are among those read.
    expect(read).toEqual(
      expect.arrayContaining([
        "runtime/next-api.ts",
        "runtime/routing/draft-mode.ts",
        "runtime/preview/preview-route-defaults.ts",
      ])
    );
    expect(
      found,
      "load next/* through loadNextModule (runtime/next-api.ts) instead"
    ).toEqual([]);
  }, 120_000);
});
