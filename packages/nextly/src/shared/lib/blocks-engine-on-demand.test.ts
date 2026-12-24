/**
 * The blocks engine's root, loaded on first use with `require`: the module an
 * `import` of it receives, loaded once, and loaded without a warning.
 *
 * `require` of an ES module refuses one whose graph awaits at its top level,
 * so the load succeeding is also the check that the engine's graph has no
 * top-level `await`: one added anywhere in it fails the first case here, with
 * `ERR_REQUIRE_ASYNC_MODULE`. Node prints an `ExperimentalWarning` for such a
 * load on the versions that still flag it; the last case runs the load in a
 * process of its own and fails on any warning printed.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { blocksEngine } from "./blocks-engine-on-demand";

describe("the blocks engine, loaded on first use", () => {
  it("is the very module an import of it receives, under Node's own loader", () => {
    // In a process of its own, as an app runs: Vitest loads an `import` of
    // the engine through its own module runner, a separate copy from what
    // Node's `require` loads, so the identity is judged where it matters.
    const script = `
      import { createRequire } from "node:module";
      const imported = await import("@nextlyhq/blocks-engine");
      const required = createRequire(import.meta.url)("@nextlyhq/blocks-engine");
      process.stdout.write(JSON.stringify({
        walkNodes: required.walkNodes === imported.walkNodes,
        sanitizeInlineStyle: required.sanitizeInlineStyle === imported.sanitizeInlineStyle,
      }));
    `;
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8" }
    );
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      walkNodes: true,
      sanitizeInlineStyle: true,
    });
  });

  it("is loaded once, every later call answering the same module", () => {
    expect(blocksEngine()).toBe(blocksEngine());
  });

  it("loads without a warning, in a process of its own", () => {
    const script = `
      import { createRequire } from "node:module";
      createRequire(import.meta.url)("@nextlyhq/blocks-engine");
    `;
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8" }
    );
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).not.toMatch(/Warning/);
  });
});
