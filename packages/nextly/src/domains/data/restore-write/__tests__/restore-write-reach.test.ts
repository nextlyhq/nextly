/**
 * The restore write is reached from inside core alone, through the import
 * engine. Its seams refuse a call without its key, so what keeps it from
 * every other caller is who can get the key and who can reach its door:
 *
 * - only the door (`restore-entry.ts`) takes the key, and no product module
 *   imports the door, so nothing but the import engine will call it;
 * - nothing under REST, the route handler or the Direct API imports anything
 *   of the restore write;
 * - the plugin SDK's source names none of it, and the collection service a
 *   plugin is handed carries none of its seams.
 *
 * Each scan has a control: a file it must find, so a scan that read nothing
 * fails rather than passing.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, expectTypeOf, it } from "vitest";

import type { PluginContext } from "../../../../plugins/plugin-context";

const SRC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);
const SDK_SRC = path.resolve(SRC, "../../plugin-sdk/src");

/** Every TypeScript source file under `dir`, tests left out. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      entry =>
        entry.isFile() &&
        /\.tsx?$/.test(entry.name) &&
        !/\.test\.tsx?$/.test(entry.name) &&
        !entry.parentPath.split(path.sep).includes("__tests__")
    )
    .map(entry => path.join(entry.parentPath, entry.name));
}

const PRODUCT = sourcesUnder(SRC);

/** The product files, relative to `src`, whose text matches `pattern`. */
function filesMatching(pattern: RegExp, files = PRODUCT): string[] {
  return files
    .filter(file => pattern.test(readFileSync(file, "utf8")))
    .map(file => path.relative(SRC, file).split(path.sep).join("/"))
    .sort();
}

/** An import of a restore-write module, by any relative path. */
const IMPORTS_RESTORE_WRITE =
  /from\s+["'][^"']*data\/restore-write\/[^"']*["']/;

describe("who reaches the restore write", () => {
  it("only its door takes the key", () => {
    expect(filesMatching(/\brestoreWriteKey\s*\(/)).toEqual([
      "domains/data/restore-write/restore-entry.ts",
      "domains/data/restore-write/restore-write-key.ts",
    ]);
  });

  it("no product module imports its door", () => {
    expect(filesMatching(/data\/restore-write\/restore-entry["']/)).toEqual([]);
  });

  it("only the seams' opener checks the key, and the seams open through it", () => {
    expect(filesMatching(/\bassertRestoreWriteKey\b/)).toEqual([
      "domains/data/restore-write/open-seam.ts",
      "domains/data/restore-write/restore-write-key.ts",
    ]);
    // The control: the scan reads the seams themselves.
    expect(filesMatching(/\bopenRestoreSeam\b/)).toEqual([
      "domains/collections/services/collection-mutation-service.ts",
      "domains/data/restore-write/open-seam.ts",
      "domains/singles/services/single-mutation-service.ts",
    ]);
  });

  it.each(["api", "route-handler", "direct-api"])(
    "nothing under %s imports any of it",
    folder => {
      const files = sourcesUnder(path.join(SRC, folder));
      // The control: the folder was read.
      expect(files.length).toBeGreaterThan(0);
      expect(filesMatching(IMPORTS_RESTORE_WRITE, files)).toEqual([]);
    }
  );

  it("the plugin SDK's source names none of it", () => {
    const files = sourcesUnder(SDK_SRC);
    // The control: the SDK's own entry was read.
    expect(
      filesMatching(/export\s+type\s*\{[^}]*PluginContext/, files).length
    ).toBeGreaterThan(0);
    expect(
      filesMatching(
        /restoreEntry|prepareRestore|restoreWriteKey|restoreSingleOnTx|prepareSingleRestore|restore-write/,
        files
      )
    ).toEqual([]);
  });

  it("the collection service a plugin is handed has none of its seams", () => {
    type PluginCollections = PluginContext["services"]["collections"];
    expectTypeOf<PluginCollections>().not.toHaveProperty("restoreEntryOnTx");
    expectTypeOf<PluginCollections>().not.toHaveProperty("restoreSingleOnTx");
    // The control: the type is the service, which does have its create door.
    expectTypeOf<PluginCollections>().toHaveProperty("createEntry");
  });

  it("the Singles service a plugin is handed has none of its seams", () => {
    type PluginSingles = PluginContext["services"]["singles"];
    expectTypeOf<PluginSingles>().not.toHaveProperty("restoreSingleOnTx");
    expectTypeOf<PluginSingles>().not.toHaveProperty("prepareSingleRestore");
    // The control: the type is the service, which does list Singles.
    expectTypeOf<PluginSingles>().toHaveProperty("list");
  });
});
