/**
 * The main entry, which a site loads at every start, loads nothing of the tool engine: that builds
 * the tools of the local server for coding tools, and only the stdio entry needs it.
 *
 * Each module of the engine says that it was asked for and refuses to load, so a failure names the
 * one the main entry reaches. The stdio entry, which needs them, is the control.
 */
import { readdirSync } from "node:fs";

import { beforeAll, describe, expect, it, vi } from "vitest";

/** Long enough to load the plugin SDK from cold, which the main entry imports. */
const COLD_LOAD_MS = 60_000;

const reached: string[] = [];

beforeAll(() => {
  const modules = readdirSync(new URL("../engine/", import.meta.url)).filter(
    name => name.endsWith(".ts")
  );
  for (const name of modules) {
    vi.doMock(`../engine/${name}`, () => {
      reached.push(`engine/${name}`);
      throw new Error(`engine/${name} was loaded`);
    });
  }
});

describe("the main entry", () => {
  it(
    "loads no module of the tool engine",
    { timeout: COLD_LOAD_MS },
    async () => {
      const entry: unknown = await import("../index").catch(
        (error: unknown) => error
      );
      expect(reached).toEqual([]);
      expect(entry).toHaveProperty("mcpPlugin");
    }
  );

  it("differs in that from the stdio entry", async () => {
    await expect(import("../stdio")).rejects.toThrow();
    expect(reached).toContain("engine/index.ts");
  });
});
