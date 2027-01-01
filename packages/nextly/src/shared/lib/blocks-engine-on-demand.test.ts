/**
 * The blocks engine's root, loaded on first use with `require`: the module an
 * `import` of it receives, loaded once, and loaded without a warning.
 *
 * The identity and the warning are judged on the loader itself, the
 * `blocksEngine()` core calls, each in a process of its own as an app runs:
 * Vitest loads an `import` of the engine through its own module runner, a
 * separate copy from what Node's `require` loads.
 *
 * `require` of an ES module refuses one whose graph awaits at its top level,
 * so the load succeeding is also the check that the engine's graph has no
 * top-level `await`: one added anywhere in it fails the first case here, with
 * `ERR_REQUIRE_ASYNC_MODULE`. Node raises an `ExperimentalWarning` for such a
 * load on the versions that still flag it; the last case records every
 * warning the loader's first call raises, and fails on any.
 */
import { describe, expect, it } from "vitest";

import { inChild } from "./__tests__/blocks-engine-in-child";
import { blocksEngine } from "./blocks-engine-on-demand";

const LOADER = "shared/lib/blocks-engine-on-demand.ts";

describe("the blocks engine, loaded on first use", () => {
  it("is the very module an import of it receives, under Node's own loader", () => {
    const out = inChild(
      `
      const loader = await import(src(${JSON.stringify(LOADER)}));
      const engine = loader.blocksEngine();
      const imported = await import("@nextlyhq/blocks-engine");
      out.same = engine === imported;
      out.walkNodes = engine.walkNodes === imported.walkNodes;
      out.sanitizeInlineStyle =
        engine.sanitizeInlineStyle === imported.sanitizeInlineStyle;
    `,
      { requireEsm: "on" }
    );
    expect(out).toEqual({
      requireModule: true,
      same: true,
      walkNodes: true,
      sanitizeInlineStyle: true,
    });
  }, 60_000);

  it("is loaded once, every later call answering the same module", () => {
    expect(blocksEngine()).toBe(blocksEngine());
  });

  it("loads without a warning, in a process of its own", () => {
    const out = inChild(
      `
      const loader = await import(src(${JSON.stringify(LOADER)}));
      // A warning is raised on a later tick: each step waits for it.
      const settle = () => new Promise(done => setImmediate(done));
      await settle();
      warnings.length = 0;
      loader.blocksEngine();
      await settle();
      out.raised = [...warnings];
      // The control: a warning raised here is one the record sees.
      process.emitWarning("control", "ExperimentalWarning");
      await settle();
      out.control = warnings.slice(out.raised.length);
    `,
      { requireEsm: "on" }
    );
    expect(out.requireModule).toBe(true);
    expect(out.raised).toEqual([]);
    expect(out.control).toEqual(["ExperimentalWarning: control"]);
  }, 60_000);
});
