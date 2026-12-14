/**
 * The integration suites' harness: `vitest.integration.config.ts` points
 * `@nextlyhq/plugin-sdk/testing` at the module that waits for the page
 * builder's start-up seed, and that specifier alone, so the module's own
 * import of the harness (`nextly/testing`) still reaches the harness.
 */
import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import integrationConfig, {
  HARNESS_AFTER_START_SEED,
} from "../../vitest.integration.config";

/** Where the integration config resolves `specifier`, or null where it leaves it. */
function aliased(specifier: string): string | null {
  const aliases = (integrationConfig.resolve?.alias ?? []) as {
    find: string | RegExp;
    replacement: string;
  }[];
  const hit = aliases.find(({ find }) =>
    typeof find === "string" ? find === specifier : find.test(specifier)
  );
  return hit?.replacement ?? null;
}

describe("the integration suites' harness", () => {
  it("resolves the plugin SDK's testing entry to the module waiting for the start seed", () => {
    expect(aliased("@nextlyhq/plugin-sdk/testing")).toBe(
      HARNESS_AFTER_START_SEED
    );
    // The path comes from `fileURLToPath`, so it uses the platform's own
    // separator: `\` on Windows, `/` elsewhere.
    expect(HARNESS_AFTER_START_SEED).toMatch(
      /src[\\/]__tests__[\\/]testing-after-start-seed\.ts$/
    );
    expect(existsSync(HARNESS_AFTER_START_SEED)).toBe(true);
  });

  it("leaves every other specifier, the harness itself included", () => {
    expect(aliased("nextly/testing")).toBeNull();
    expect(aliased("@nextlyhq/plugin-sdk")).toBeNull();
    expect(aliased("@nextlyhq/plugin-sdk/testing/extra")).toBeNull();
  });
});
