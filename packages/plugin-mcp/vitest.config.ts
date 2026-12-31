import { defineConfig } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

export default defineConfig({
  esbuild: { jsx: "automatic", jsxImportSource: "react" },
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // The integration lane owns these; running them here too would boot a real
    // instance inside the parallel unit step.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "src/**/*.integration.test.ts",
    ],
    // The consent page's suites render React under jsdom, which each such file
    // asks for itself (`@vitest-environment jsdom`), so the others stay in
    // node. Rendering through the admin's own components is heavier than
    // vitest's 5s default is sized for on a loaded runner.
    testTimeout: 10_000,
    // Tears renders down between cases.
    setupFiles: [
      "../../scripts/vitest-dom-setup.ts",
      "./src/admin/__tests__/dom-setup.ts",
    ],
  },
});
