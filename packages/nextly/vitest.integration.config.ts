// Integration test config for nextly. Runs only *.integration.test.ts files.
// Why a separate config: integration tests need real DB connections, longer
// timeouts, and isolated runs from unit tests. F18 introduced this split.

import path from "path";

import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

import { nextlyForTemplates } from "./src/__tests__/template-imports";
import {
  integrationProjects,
  integrationWorkers,
} from "./src/__tests__/worker-database-guard";

// One worker unless the run asks for more with NEXTLY_INTEGRATION_WORKERS, and
// refused when more than one would share a database a TEST_*_URL names.
const workers = integrationWorkers(process.env);

export default defineConfig({
  // A template's `nextly` imports resolve to this package's source, as in
  // the unit run, so a test can boot a template's own collections.
  plugins: [tsconfigPaths(), nextlyForTemplates()],
  resolve: {
    alias: {
      "@nextly/storage": path.resolve(__dirname, "./src/storage/index.ts"),
    },
  },
  test: {
    // What each file loaded on its last run, so `--changed` and `related` pick
    // tests from real dependencies rather than a static import graph.
    experimental: { recordDependencies: true },
    globals: true,
    environment: "node",
    setupFiles: ["./src/__tests__/setup.ts"],
    // Prints the run's transaction escapes, grouped by call site, at its end;
    // holds each worker to a database of its own; and fails the run on any
    // request a test made to Nextly's usage-data ingest address.
    globalSetup: [
      "./src/__tests__/transaction-escapes-inventory.ts",
      "./src/__tests__/worker-database-guard.ts",
      "./src/__tests__/usage-ingest-guard.ts",
    ],
    exclude: ["node_modules", "dist", ".turbo", "**/*.d.ts"],
    // Why longer timeouts: integration tests do real DB I/O, schema setup,
    // and teardown. 30s gives Neon-style cold starts plus per-test schema
    // creation room to breathe.
    testTimeout: 30000,
    hookTimeout: 30000,
    // Why singleFork: per-test schema isolation handles concurrency, but
    // running multiple test files against the same container in parallel
    // can saturate connections. Sequential is conservative; we can revisit
    // with parallel forks later if the runtime becomes a bottleneck.
    // One worker by default: Vitest 4 removed `poolOptions.forks.singleFork`
    // and ignores it; `maxWorkers: 1` is its replacement. Each file keeps its
    // own module graph (the default isolation), as it did inside the single
    // fork.
    pool: "forks",
    maxWorkers: workers,
    // On one worker, files run one after another: the suites that exercise
    // system tables with a fixed name (`nextly_schema_events`) cannot use the
    // per-file table prefix, so two of them sharing a database drop and
    // recreate the same table out from under each other. With more workers
    // each worker process has a database of its own (in-memory SQLite, or the
    // PostgreSQL or MySQL database the global setup made for its pool id), so
    // files run in parallel across workers and still one at a time within each.
    fileParallelism: workers > 1,
    // Measurement only, never merged: which lines and branches of the two mutation services the
    // integration suites reach, per dialect, written as JSON for the run's artifacts.
    coverage: {
      enabled: true,
      provider: "v8",
      include: [
        "src/domains/collections/services/collection-mutation-service.ts",
        "src/domains/singles/services/single-mutation-service.ts",
      ],
      reporter: ["json"],
      reportsDirectory: "coverage-integration",
    },
    // Every file in a first group, and those that take a server-wide lock in
    // a second that starts once the first has finished.
    projects: integrationProjects({
      include: ["src/**/*.integration.test.ts"],
    }),
  },
});
