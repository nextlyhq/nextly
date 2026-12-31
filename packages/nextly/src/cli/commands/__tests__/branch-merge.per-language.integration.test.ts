/**
 * Migrations of merged branches, on per-language storage as every installation runs it. The cases
 * are shared by both layouts' suites (`branch-merge-cases`).
 */
import { vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";

import { branchMergeCases } from "./helpers/branch-merge-cases";

perLanguageStorageSuite();

/** The configuration the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

branchMergeCases({ layout: "per-language", loaded });
