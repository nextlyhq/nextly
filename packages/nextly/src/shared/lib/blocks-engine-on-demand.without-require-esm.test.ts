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
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { EVERY_NODE } from "./__tests__/rich-text-html.fixture";
import { convertRichTextToHtml } from "./rich-text-html";

const SOURCE = resolve(import.meta.dirname, "../..");

/** The engine's root file, wherever pnpm placed the package. */
const ENGINE_ROOT = /\/blocks-engine\/dist\/index\.mjs$/;

/**
 * Runs `body` in a child Node, with `require(esm)` off unless `requireOn`.
 * The source's relative imports carry no extension, so a resolve hook adds
 * `.ts` to those made from this package's source; a load hook records every
 * module loaded, by URL, as `loaded`. `body` reads `src(path)` for a source
 * module's URL, and `env` from the environment, and writes its answer to
 * `out`.
 */
function inChild(
  body: string,
  {
    requireOn = false,
    env = {},
  }: { requireOn?: boolean; env?: Record<string, string> } = {}
): Record<string, unknown> {
  const script = `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const loaded = [];
    const SOURCE = process.env.ENGINE_SOURCE;
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (
          context.parentURL?.startsWith(pathToFileURL(SOURCE).href) &&
          /^\\.\\.?\\//.test(specifier) &&
          !/\\.[cm]?[jt]s$/.test(specifier)
        ) {
          try {
            return nextResolve(specifier + ".ts", context);
          } catch {
            return nextResolve(specifier + "/index.ts", context);
          }
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        loaded.push(url);
        return nextLoad(url, context);
      },
    });
    const src = path => pathToFileURL(SOURCE + "/" + path).href;
    const out = { requireModule: process.features.require_module };
    ${body}
    process.stdout.write(JSON.stringify(out));
  `;
  const run = spawnSync(
    process.execPath,
    [
      ...(requireOn ? [] : ["--no-experimental-require-module"]),
      "--experimental-transform-types",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    {
      cwd: resolve(SOURCE, ".."),
      env: { ...process.env, ...env, ENGINE_SOURCE: SOURCE, NODE_OPTIONS: "" },
      encoding: "utf8",
      timeout: 60_000,
    }
  );
  if (run.status !== 0) {
    throw new Error(`child exited ${run.status}:\n${run.stderr}`);
  }
  return JSON.parse(run.stdout) as Record<string, unknown>;
}

describe("the blocks engine where require(esm) is turned off", () => {
  it("is loaded by the boot's step, and answers the module an import receives", () => {
    const out = inChild(`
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
    `);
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

  it("renders rich text to the HTML it renders where require(esm) is on", () => {
    const out = inChild(
      `
      const loader = await import(src("shared/lib/blocks-engine-on-demand.ts"));
      await loader.loadBlocksEngineWhereRequireCannot();
      const { convertRichTextToHtml } = await import(src("shared/lib/rich-text-html.ts"));
      out.html = convertRichTextToHtml(JSON.parse(process.env.RICH_TEXT));
    `,
      { env: { RICH_TEXT: JSON.stringify(EVERY_NODE) } }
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
      { requireOn: true }
    );
    expect(out.requireModule).toBe(true);
    expect(out.afterBootStep).toEqual([]);
    // The control: the hook sees the engine's root once it is loaded.
    expect(out.afterFirstUse).toHaveLength(1);
  }, 90_000);
});
