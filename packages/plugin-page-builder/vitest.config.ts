import { defineConfig } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

// React JSX in tests uses the automatic runtime; renderToStaticMarkup runs in node.
export default defineConfig({
  esbuild: { jsx: "automatic", jsxImportSource: "react" },
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    environment: "node",
    // Unit tests live in src/. The Playwright e2e/ suite runs separately (needs a live
    // playground + browser) and must not be collected by vitest.
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // Integration tests boot a real Nextly against a database and have their
    // own config, exactly as core's split does. Collected here they would run
    // in the unit job, where no database is provisioned.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "src/**/*.integration.test.ts",
    ],
    // Runs fresh inside EACH test file's own resolved environment, which is
    // what lets one file serve both the node suites and the jsdom ones — see
    // the guard it opens with.
    setupFiles: ["../../scripts/vitest-dom-setup.ts"],
    // The admin suites here render the builder editor under jsdom, and the
    // first test or hook in a file pays for importing its module graph. In the
    // unit lane this package shares a 4-vCPU runner with every other package,
    // and imports have taken 61-70% of its run there, so the 5 s test and 10 s
    // hook defaults time out on load rather than on anything a test checks.
    // admin (10 s) and builder (30 s) carry raised budgets for the same reason.
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
