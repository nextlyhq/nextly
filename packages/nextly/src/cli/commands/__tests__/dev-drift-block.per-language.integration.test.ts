/**
 * The development server's block of the changes not yet in a migration, on per-language storage,
 * as every installation runs (`devDriftBlockCases`).
 */
import { vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";

import { devDriftBlockCases } from "./helpers/dev-drift-block-cases";

perLanguageStorageSuite();

const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
  hold: undefined as Promise<void> | undefined,
  compared: 0,
}));

// `../program` imports every command; the commands under test are handed their context.
vi.mock("../../program", () => ({ createContext: () => ({ logger: {} }) }));

// The configuration a reload and the commands read, as the project's file would give it.
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "nextly.config.ts",
    dependencies: [],
  }),
}));

// A report's comparison, counted, and held while a test holds it: a reload that waited for its
// report would not resolve while it is held.
vi.mock(
  "../../../domains/schema/migrate/unwritten-changes",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("../../../domains/schema/migrate/unwritten-changes")
      >();
    return {
      ...real,
      unwrittenChangesOf: async (
        ...args: Parameters<typeof real.unwrittenChangesOf>
      ) => {
        loaded.compared += 1;
        await loaded.hold;
        return real.unwrittenChangesOf(...args);
      },
    };
  }
);

devDriftBlockCases(loaded, "on per-language storage");
