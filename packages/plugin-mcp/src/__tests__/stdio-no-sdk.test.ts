/**
 * The stdio export loads without `@nextlyhq/plugin-sdk`. A project installs
 * this package for its coding tools without adding the plugin to its config,
 * and the SDK is an optional peer, so it is not there to load: an import of it
 * anywhere in the stdio entry's graph would stop `nextly mcp` with
 * `ERR_MODULE_NOT_FOUND`.
 *
 * Every import of the SDK fails here, as it does in such a project: its root
 * and each subpath it publishes, read from its own manifest, so a subpath it
 * adds is refused here too. The root entry, the AI-app door, does import it,
 * and failing to load it is the control that shows the stand-in is reached.
 */
import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it, vi } from "vitest";

/** Every specifier the SDK can be imported by: its root, and each subpath its manifest exports. */
const SDK_SPECIFIERS = Object.keys(
  (
    JSON.parse(
      readFileSync(
        new URL("../../../plugin-sdk/package.json", import.meta.url),
        "utf8"
      )
    ) as { exports: Record<string, unknown> }
  ).exports
).map(entry =>
  entry === "."
    ? "@nextlyhq/plugin-sdk"
    : `@nextlyhq/plugin-sdk/${entry.slice(2)}`
);

beforeAll(() => {
  for (const specifier of SDK_SPECIFIERS) {
    vi.doMock(specifier, () => {
      throw new Error(`Cannot find package '${specifier}'`);
    });
  }
});

describe("the stdio export", () => {
  it("reads every way the SDK can be imported", () => {
    // The control on the list itself: the root and the subpaths the plugin's own code uses.
    expect(SDK_SPECIFIERS).toEqual(
      expect.arrayContaining([
        "@nextlyhq/plugin-sdk",
        "@nextlyhq/plugin-sdk/testing",
        "@nextlyhq/plugin-sdk/admin",
      ])
    );
  });

  it("loads with no @nextlyhq/plugin-sdk installed", async () => {
    const stdio = await import("../stdio");
    expect(typeof stdio.startStdioServer).toBe("function");
  });

  it("is the only entry that does: the root entry needs the SDK", async () => {
    await expect(import("../index")).rejects.toThrow(
      /error when mocking a module/
    );
  });
});
