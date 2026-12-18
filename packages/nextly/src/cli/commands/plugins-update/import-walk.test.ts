/**
 * What `walkImports` finds a file loads, read without loading anything:
 * which forms count as loading a module when the code runs, which don't,
 * and how it follows the project's own files.
 *
 * What would separate a correct walk from a broken one: a type-only import
 * counted as a load, a load by `require`, `import()` or `import x =
 * require()` missed, a name only known at run time taken as complete, a
 * comment read as code, a cycle read forever or a file read twice, and an
 * unread file or the bound passed over in silence.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { importedPackages, walkImports } from "./import-walk";

/** Every file the walk reads, in order. */
const reads = vi.hoisted(() => ({ files: [] as string[] }));

vi.mock("node:fs/promises", async () => {
  const actual =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    );
  return {
    ...actual,
    readFile: ((path: string, ...rest: unknown[]) => {
      reads.files.push(String(path));
      return (actual.readFile as (...args: unknown[]) => unknown)(
        path,
        ...rest
      );
    }) as typeof actual.readFile,
  };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nextly-import-walk-"));
  reads.files = [];
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Writes `files` under the folder, by name, and answers the first's path. */
async function project(files: Record<string, string>): Promise<string> {
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(dir, name), text);
  }
  return join(dir, Object.keys(files)[0] ?? "");
}

/** The packages the walk from one file's text finds, sorted. */
async function packagesOf(text: string): Promise<string[]> {
  const walk = await walkImports(await project({ "entry.ts": text }));
  // A text the parser refused would answer nothing, which no case may pass on.
  if (walk === undefined) throw new Error("the entry was not read");
  return [...walk.packages].sort();
}

describe("what counts as loading a module", () => {
  it("leaves out a type-only import, a type-only named re-export and export type *", async () => {
    expect(
      await packagesOf(
        [
          `import type { A } from "whole-type";`,
          `import { type B, type C } from "inline-types";`,
          `export { type D } from "reexported-type";`,
          `export type * from "all-types";`,
        ].join("\n")
      )
    ).toEqual([]);
  });

  it("counts export *, a mixed value-and-type import and a side-effect import", async () => {
    expect(
      await packagesOf(
        [
          `export * from "all-values";`,
          `import { type A, b } from "mixed";`,
          `import "side-effect";`,
        ].join("\n")
      )
    ).toEqual(["all-values", "mixed", "side-effect"]);
  });

  it("counts require, import() and import x = require, each by its package", async () => {
    expect(
      await packagesOf(
        [
          `const a = require("required/sub");`,
          `const b = await import("@scope/dynamic/deep");`,
          `import c = require("import-equals");`,
        ].join("\n")
      )
    ).toEqual(["@scope/dynamic", "import-equals", "required"]);
  });

  it("reads import x = Ns.Member as no load at all", async () => {
    const walk = await walkImports(
      await project({
        "entry.ts": `namespace Ns { export const Member = 1; }\nimport x = Ns.Member;\n`,
      })
    );
    expect([...(walk?.packages ?? [])]).toEqual([]);
    expect(walk?.atRunTime).toBe(false);
  });

  it("marks a load by a name only known when it runs", async () => {
    const walk = await walkImports(
      await project({
        "entry.ts": `const name = process.env.WHICH;\nconst m = require(name);\n`,
      })
    );
    expect(walk?.atRunTime).toBe(true);
    expect([...(walk?.packages ?? [])]).toEqual([]);
  });

  it("ignores a load mentioned in a comment", async () => {
    const walk = await walkImports(
      await project({
        "entry.ts": `// await import("in-a-comment");\n/* require("in-a-block") */\nexport default {};\n`,
      })
    );
    expect([...(walk?.packages ?? [])]).toEqual([]);
    expect(walk?.atRunTime).toBe(false);
  });
});

describe("the project's own files", () => {
  it("follows them in turn, reading through each to the packages it loads", async () => {
    const entry = await project({
      "entry.ts": `import { a } from "./a";\n`,
      "a.ts": `export { b as a } from "./b.mjs";\n`,
      "b.mjs": `import "deep-package";\nexport const b = 1;\n`,
    });
    const walk = await walkImports(entry);
    expect([...(walk?.packages ?? [])]).toEqual(["deep-package"]);
    expect(walk?.unread).toEqual([]);
  });

  it("follows a .js, .mjs, .cjs or .jsx path to the TypeScript file behind it, as the config build does", async () => {
    const entry = await project({
      "entry.ts": [
        `import "./a.js";`,
        `import "./b.mjs";`,
        `import "./c.cjs";`,
        `import "./d.jsx";`,
      ].join("\n"),
      "a.ts": `import "from-ts";\n`,
      "b.mts": `import "from-mts";\n`,
      "c.cts": `import "from-cts";\n`,
      "d.tsx": `import "from-tsx";\n`,
    });
    const walk = await walkImports(entry);
    expect(walk?.unread).toEqual([]);
    expect([...(walk?.packages ?? [])].sort()).toEqual([
      "from-cts",
      "from-mts",
      "from-ts",
      "from-tsx",
    ]);
  });

  it("reads the .js file itself first, where it is there", async () => {
    const entry = await project({
      "entry.ts": `import "./both.js";\n`,
      "both.js": `import "from-js";\n`,
      "both.ts": `import "from-ts";\n`,
    });
    expect([...((await walkImports(entry))?.packages ?? [])]).toEqual([
      "from-js",
    ]);
  });

  it("reads each file of a cycle once", async () => {
    const entry = await project({
      "entry.ts": `import "./a";\n`,
      "a.ts": `import "./b";\nimport "a-package";\n`,
      "b.ts": `import "./a";\nimport "./entry";\nimport "b-package";\n`,
    });
    const walk = await walkImports(entry);
    expect([...(walk?.packages ?? [])].sort()).toEqual([
      "a-package",
      "b-package",
    ]);
    expect(reads.files.sort()).toEqual(
      ["a.ts", "b.ts", "entry.ts"].map(name => join(dir, name)).sort()
    );
  });

  it("names one it can't find, and one it can't parse, as unread", async () => {
    const entry = await project({
      "entry.ts": `import "./missing";\nimport "./broken";\n`,
      "broken.ts": `export default {{{;\n`,
    });
    const walk = await walkImports(entry);
    expect(walk?.unread).toEqual([
      join(dir, "missing"),
      join(dir, "broken.ts"),
    ]);
    expect((await importedPackages(entry))?.complete).toBe(false);
  });

  it("stops at its bound, naming the next file as unread", async () => {
    // A chain longer than the bound: each file loads the next, the last a package.
    const files: Record<string, string> = {};
    const length = 205;
    for (let index = 0; index < length; index += 1) {
      files[`f${index}.ts`] =
        index === length - 1
          ? `import "beyond-the-bound";\n`
          : `import "./f${index + 1}";\n`;
    }
    const walk = await walkImports(await project(files));
    expect(walk?.packages.has("beyond-the-bound")).toBe(false);
    expect(walk?.unread).toHaveLength(1);
    expect(reads.files.length).toBeLessThanOrEqual(200);
  });

  it("answers nothing for a file it can't read or parse itself", async () => {
    expect(await walkImports(join(dir, "nothing-here.ts"))).toBeUndefined();
    expect(
      await walkImports(await project({ "entry.ts": "export default {{{;" }))
    ).toBeUndefined();
  });
});
