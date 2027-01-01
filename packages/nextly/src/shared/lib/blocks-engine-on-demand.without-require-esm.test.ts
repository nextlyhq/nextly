/**
 * The blocks engine's root on a Node that can't `require()` an ES module.
 *
 * A host may turn `require(esm)` off: AWS Lambda, and so Vercel functions,
 * start Node with `--no-experimental-require-module`. The engine is published
 * only as an ES module, so there `require` cannot load it: the service boot
 * loads it with `import()` first, and every call after answers that module.
 * Where `require(esm)` is on, the boot's step loads nothing, and the engine
 * stays on demand.
 *
 * Judged in a process of its own started with that flag, on the source
 * modules (Node strips their types), so nothing the test runner preloads can
 * hide a failure. The control: the child reports whether `require(esm)` is
 * really off there.
 */
import { describe, expect, it } from "vitest";

import { inChild } from "./__tests__/blocks-engine-in-child";
import { EVERY_NODE } from "./__tests__/rich-text-html.fixture";
import { convertRichTextToHtml } from "./rich-text-html";

/** The engine's root file, wherever pnpm placed the package. */
const ENGINE_ROOT = /\/blocks-engine\/dist\/index\.mjs$/;

describe("the blocks engine where require(esm) is turned off", () => {
  it("is loaded by the boot's step, and answers the module an import receives", () => {
    const out = inChild(
      `
      const loader = await import(src("shared/lib/blocks-engine-on-demand.ts"));
      try {
        loader.blocksEngine();
        out.before = "loaded";
      } catch (error) {
        out.before = { code: error.code, logMessage: error.logMessage };
      }
      await loader.loadBlocksEngineWhereRequireCannot();
      const imported = await import("@nextlyhq/blocks-engine");
      out.same = loader.blocksEngine() === imported;
    `,
      { requireEsm: "off" }
    );
    expect(out.requireModule).toBe(false);
    // Before the boot's step, a call is refused by name, not by `require`'s
    // ERR_REQUIRE_ESM.
    expect(out.before).toEqual({
      code: "INTERNAL_ERROR",
      logMessage: expect.stringContaining(
        "asked for before Nextly's services started"
      ),
    });
    expect(out.same).toBe(true);
  }, 90_000);

  it("answers in a second copy of the module once the first copy's boot has loaded it", () => {
    // A server that bundles Nextly, or installs it twice, holds this module more
    // than once. Only the copy that boots runs the boot's step: another finds the
    // services registered and starts nothing.
    const out = inChild(
      `
      const url = src("shared/lib/blocks-engine-on-demand.ts");
      const booted = await import(url);
      const other = await import(url + "?copy=2");
      out.twoCopies = booted.blocksEngine !== other.blocksEngine;
      await booted.loadBlocksEngineWhereRequireCannot();
      try {
        out.same = other.blocksEngine() === booted.blocksEngine();
      } catch (error) {
        out.refused = error.logMessage;
      }
    `,
      { requireEsm: "off" }
    );
    expect(out.requireModule).toBe(false);
    // The control: the two are copies, not one module imported twice.
    expect(out.twoCopies).toBe(true);
    expect(out.refused).toBeUndefined();
    expect(out.same).toBe(true);
  }, 90_000);

  it("renders rich text to the HTML it renders where require(esm) is on", () => {
    const out = inChild(
      `
      const loader = await import(src("shared/lib/blocks-engine-on-demand.ts"));
      await loader.loadBlocksEngineWhereRequireCannot();
      const { convertRichTextToHtml } = await import(src("shared/lib/rich-text-html.ts"));
      out.html = convertRichTextToHtml(JSON.parse(process.env.RICH_TEXT));
    `,
      { requireEsm: "off", env: { RICH_TEXT: JSON.stringify(EVERY_NODE) } }
    );
    expect(out.requireModule).toBe(false);
    // Every node type the converter writes, inline styles and colours
    // included, so each of its calls into the engine is made.
    expect(out.html).toBe(convertRichTextToHtml(EVERY_NODE));
    expect(out.html).toMatch(/<strong\b/);
  }, 90_000);

  it("where require(esm) is on, leaves the engine unloaded until first use", () => {
    const out = inChild(
      `
      const loader = await import(src("shared/lib/blocks-engine-on-demand.ts"));
      await loader.loadBlocksEngineWhereRequireCannot();
      out.afterBootStep = loaded.filter(url => ${ENGINE_ROOT}.test(url));
      loader.blocksEngine();
      out.afterFirstUse = loaded.filter(url => ${ENGINE_ROOT}.test(url));
    `,
      { requireEsm: "on" }
    );
    expect(out.requireModule).toBe(true);
    expect(out.afterBootStep).toEqual([]);
    // The control: the hook sees the engine's root once it is loaded.
    expect(out.afterFirstUse).toHaveLength(1);
  }, 90_000);
});
