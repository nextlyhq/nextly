import { sep } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, type Plugin } from "vitest/config";

// No module cache between runs: `scripts/vitest-module-cache.mjs` says why.
import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";

/** The repository's starter projects, as a prefix of the paths Vite hands out: with `/` on Windows too. */
const TEMPLATES = fileURLToPath(new URL("../../templates/", import.meta.url))
  .split(sep)
  .join("/");
const HERE = fileURLToPath(import.meta.url);

/**
 * A template's own code, which the blog fixture loads, has no `node_modules` to find a package
 * in: a package it imports is the one this app has.
 */
const templatesUseThisAppsPackages: Plugin = {
  name: "templates-use-this-apps-packages",
  enforce: "pre",
  resolveId(source, importer) {
    if (!importer?.startsWith(TEMPLATES) || /^[./]/.test(source)) return null;
    return this.resolve(source, HERE, { skipSelf: true });
  },
};

// Vitest config for playground-internal tooling. Discovers unit tests under
// scripts/__tests__/ for the dev-experience helpers (doctor, seed, reset).
//
// Default environment stays "node": some fixtures here assert that a module
// throws when it detects a browser-like global (`window`), which a blanket
// jsdom environment would defeat. A suite needing DOM APIs opts into jsdom
// itself via a `// @vitest-environment jsdom` docblock rather than changing the
// default for every other one.
export default defineConfig({
  plugins: [templatesUseThisAppsPackages],
  test: {
    fsModuleCache,
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    globals: false,
    environment: "node",
    // The upgrade gate's own units beside it; its gate needs a database, so it
    // runs in the integration config.
    include: [
      "scripts/__tests__/**/*.test.ts",
      "upgrade-gate/**/*.test.ts",
      // The site's own route wiring, beside the routes it checks.
      "src/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/*.integration.test.ts"],
  },
});
