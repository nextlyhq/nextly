// Integration test config for adapter-sqlite.
// Why a separate config: integration tests need real DB connections (or
// in-memory SQLite), longer timeouts, and isolated runs from unit tests.
// F18 introduced this split.

import { defineConfig } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

export default defineConfig({
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    include: ["src/**/*.integration.test.ts"],
    exclude: ["node_modules", "dist", ".turbo"],
    testTimeout: 30000,
    hookTimeout: 30000,
    // One file at a time on one worker, against the one test database.
    // `poolOptions.forks.singleFork` did this before Vitest 4, which removed
    // `poolOptions` and ignores it, so files could run in parallel.
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
  },
});
