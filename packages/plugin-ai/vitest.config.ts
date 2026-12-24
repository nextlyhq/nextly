import { defineConfig } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

// Unit and contract suites only; the integration lane, which boots Nextly on
// each dialect, has its own config. The provider contract suites answer from
// recorded responses through a transport standing in for core's plugin
// transport, so none of them reaches the network.
export default defineConfig({
  esbuild: { jsx: "automatic", jsxImportSource: "react" },
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.integration.test.ts"],
    // The AI settings pages' suites render React under jsdom, which each such
    // file asks for itself (`@vitest-environment jsdom`), so the node suites
    // stay in node. Rendering through the admin's own components is heavier
    // than vitest's 5s default is sized for on a loaded runner.
    testTimeout: 10_000,
    // The shared DOM setup tears renders down between cases; the second
    // gives jsdom the globals the admin bundle needs at import time.
    setupFiles: [
      "../../scripts/vitest-dom-setup.ts",
      "./src/admin/client/__tests__/dom-setup.ts",
    ],
  },
});
