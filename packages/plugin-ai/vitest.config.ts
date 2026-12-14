import { defineConfig } from "vitest/config";

// Unit and contract suites only; the integration lane, which boots Nextly on
// each dialect, has its own config. The provider contract suites answer from
// recorded responses through a transport standing in for core's plugin
// transport, so none of them reaches the network.
export default defineConfig({
  test: {
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.integration.test.ts"],
  },
});
