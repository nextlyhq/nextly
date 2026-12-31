/**
 * Migrations of merged branches, on the earlier layout: translatable values on the main tables. The cases
 * are shared by both layouts' suites (`branch-merge-cases`).
 */
import { vi } from "vitest";

import { branchMergeCases } from "./helpers/branch-merge-cases";

/** The configuration the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

branchMergeCases({ layout: "earlier", loaded });
