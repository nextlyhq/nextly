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
 * @module shared/lib/blocks-engine-on-demand
 */
import { createRequire } from "node:module";

import type * as BlocksEngineModule from "@nextlyhq/blocks-engine";

/** The blocks engine's root entry, as an `import` of it would type it. */
type BlocksEngine = typeof BlocksEngineModule;

const load = createRequire(import.meta.url);

let engine: BlocksEngine | undefined;

/** The blocks engine's root entry, loaded on the first call. */
export function blocksEngine(): BlocksEngine {
  engine ??= load("@nextlyhq/blocks-engine") as BlocksEngine;
  return engine;
}
