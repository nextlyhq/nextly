/**
 * The blocks engine's root entry, loaded the first time core needs it rather
 * when core is imported.
 *
 * The root entry holds the engine's style compiler and, through it, its CSS
 * parser: about 1.8 MB that importing `nextly` or `nextly/runtime` would
 * otherwise load on every cold start, before any request asks for rich text,
 * an inline style or a document walk. The few core modules that use it call
 * {@link blocksEngine} inside the functions that need it, and only those
 * functions pay for the load, once per process.
 *
 * Loaded with `require`, so the functions that use it stay synchronous and no
 * published export changes shape: Node loads an ES module through `require`
 * from 22.12 on, the same instance a later `import` of it receives. This is
 * the one place core loads the engine's root this way; its runtime-free
 * subpaths (`/format`, `/contrast`) are imported as usual.
 *
 * A host may turn `require(esm)` off: AWS Lambda, and so Vercel functions,
 * start Node with `--no-experimental-require-module`, and there `require`
 * cannot load the engine, which is published only as an ES module. So where
 * `process.features.require_module` is false, the service boot loads it with
 * `import()` before any service runs ({@link loadBlocksEngineWhereRequireCannot}),
 * and every later call answers that module. On such a host the engine loads
 * with the boot rather than on first use, as much as before it was deferred.
 *
 * On `globalThis`, as the rest of the start's state is, so the engine one copy
 * of this module loaded is found by another: a server that bundles Nextly, or
 * installs it twice, can hold several, and only the copy that registers the
 * services runs the boot's step.
 *
 * @module shared/lib/blocks-engine-on-demand
 */
import { createRequire } from "node:module";

import type * as BlocksEngineModule from "@nextlyhq/blocks-engine";

import { NextlyError } from "../../errors/nextly-error";

/** The blocks engine's root entry, as an `import` of it would type it. */
type BlocksEngine = typeof BlocksEngineModule;

const load = createRequire(import.meta.url);

const globalForEngine = globalThis as unknown as {
  __nextly_blocksEngine?: BlocksEngine;
};

/** Whether this Node loads an ES module through `require`. */
function requireLoadsModules(): boolean {
  return process.features.require_module !== false;
}

/**
 * Loads the engine with `import()` where `require` cannot load it, so a later
 * {@link blocksEngine} call answers without `require`. Where `require` can,
 * it loads nothing, and the engine stays on demand. Called by the service
 * boot, before any service can ask for the engine.
 */
export async function loadBlocksEngineWhereRequireCannot(): Promise<void> {
  if (
    globalForEngine.__nextly_blocksEngine !== undefined ||
    requireLoadsModules()
  ) {
    return;
  }
  globalForEngine.__nextly_blocksEngine = await import(
    "@nextlyhq/blocks-engine"
  );
}

/** The blocks engine's root entry, loaded on the first call. */
export function blocksEngine(): BlocksEngine {
  const loaded = globalForEngine.__nextly_blocksEngine;
  if (loaded !== undefined) return loaded;
  if (!requireLoadsModules()) {
    // Only before the boot has run on a host without `require(esm)`: named
    // here, rather than left to `require`'s ERR_REQUIRE_ESM, which would not
    // say that the boot is what loads the engine there.
    throw new NextlyError({
      code: "INTERNAL_ERROR",
      publicMessage: "An unexpected error occurred.",
      logMessage:
        "The blocks engine was asked for before Nextly's services started. " +
        "This Node.js runtime has require(esm) turned off " +
        "(process.features.require_module is false, as on AWS Lambda and " +
        "Vercel functions), so the engine is loaded with import() when the " +
        "services start, and cannot be loaded on demand before that.",
    });
  }
  const engine = load("@nextlyhq/blocks-engine") as BlocksEngine;
  globalForEngine.__nextly_blocksEngine = engine;
  return engine;
}
