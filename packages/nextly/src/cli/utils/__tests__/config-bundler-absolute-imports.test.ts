/**
 * The config bundler compiles a file a config imports by its absolute path,
 * in either platform's spelling, and leaves only packages for Node to resolve
 * when the bundle loads.
 *
 * A Windows path left in the bundle as written (`import "D:\app\x.ts"`) is
 * refused by Node's ESM loader, which reads the drive letter as a URL scheme,
 * so the config never loaded on Windows. The bundle is built here by esbuild
 * itself with the loader's own plugin; a second plugin after it stands in for
 * the file system and records every import the first one left to esbuild to
 * compile, so the Windows spellings are exercised on any platform.
 */
import { build, type Plugin } from "esbuild";
import { describe, expect, it } from "vitest";

import { nodeModulesExternalPlugin } from "../config-bundler";

/** Imports the bundle compiles: relative, and absolute in each spelling. */
const FILES = [
  "./local.ts",
  "/srv/app/shared.ts",
  "D:\\a\\app\\src\\collections\\config\\define-config.ts",
  "C:/Users/someone/app/shared.ts",
  "\\\\server\\share\\app\\shared.ts",
];

/** Imports left to Node: packages and their subpaths, a builtin. */
const PACKAGES = ["nextly/config", "@nextlyhq/adapter-sqlite", "node:path"];

/** The imports esbuild compiled when it bundled a config importing `specifiers`. */
async function compiled(specifiers: string[]): Promise<string[]> {
  const seen: string[] = [];
  // After the loader's plugin: an import that plugin leaves to esbuild reaches
  // this one, which answers it with a stub module rather than a file on disk.
  const stubFiles: Plugin = {
    name: "stub-files",
    setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        seen.push(args.path);
        return { path: args.path, namespace: "stub" };
      });
      b.onLoad({ filter: /.*/, namespace: "stub" }, args => ({
        contents: `export default ${JSON.stringify(args.path)};`,
        loader: "js",
      }));
    },
  };
  await build({
    stdin: {
      contents: specifiers
        .map(
          (specifier, at) => `import m${at} from ${JSON.stringify(specifier)};`
        )
        .concat(
          `export default [${specifiers.map((_, at) => `m${at}`).join(", ")}];`
        )
        .join("\n"),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
    plugins: [nodeModulesExternalPlugin, stubFiles],
  });
  return seen;
}

describe("the config bundler's externals", () => {
  it("compiles a file imported by a relative or absolute path, in either platform's spelling", async () => {
    expect(await compiled(FILES)).toEqual(FILES);
  });

  it("leaves packages and builtins for Node to resolve", async () => {
    // The control: a plugin that compiled everything would pass the case above.
    expect(await compiled(PACKAGES)).toEqual([]);
  });
});
