// Integration tests for commerce. Runs only *.integration.test.ts files.
//
// A separate config, as core and the page builder keep: these boot a real
// Nextly against a database on each dialect, so they need longer timeouts and
// must not run in the unit job, where no database is provisioned.

import { defineConfig } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

export default defineConfig({
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    name: "plugin-commerce-integration",
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // Real database I/O, schema setup and teardown, so the unit default is
    // far too tight.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // System tables are shared, so suites cannot safely interleave.
    fileParallelism: false,
    // The MySQL leg hands every package the same `--shard` of fourteen, and this suite has fewer
    // files than that: a shard holding none of them passes rather than failing before a test runs.
    passWithNoTests: true,
  },
});
