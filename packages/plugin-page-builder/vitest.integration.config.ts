// Integration test config for the page-builder plugin. Runs only
// *.integration.test.ts files.
//
// Why a separate config, mirroring core's: these boot a real Nextly against a
// database, so they need longer timeouts and must not run in the unit job,
// where no database is provisioned. A suite covering a field type's storage is
// per-dialect by nature — Postgres stores `jsonb`, MySQL `json`, SQLite `text`,
// and each parses on read differently — so it has to be runnable against each.

import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

/**
 * The harness every suite here boots with, waiting for the page builder's
 * start-up seed before it returns. The seed runs after the boot hands out the
 * instance, as it does on a real site, whose first request usually comes once
 * it has settled; a suite acting at once would race its writes on PostgreSQL
 * and MySQL. `src/__tests__/testing-after-start-seed.ts` says how.
 */
export const HARNESS_AFTER_START_SEED = fileURLToPath(
  new URL("./src/__tests__/testing-after-start-seed.ts", import.meta.url)
);

export default defineConfig({
  esbuild: { jsx: "automatic", jsxImportSource: "react" },
  resolve: {
    alias: [
      // The exact specifier alone, so `nextly/testing`, which the wrapper
      // imports the harness from, is left as it is.
      {
        find: /^@nextlyhq\/plugin-sdk\/testing$/,
        replacement: HARNESS_AFTER_START_SEED,
      },
    ],
  },
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    name: "plugin-page-builder-integration",
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // Real database I/O, schema setup and teardown, so the unit default is
    // far too tight.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // System tables are shared, so suites cannot safely interleave.
    fileParallelism: false,
  },
});
