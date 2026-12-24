/**
 * Whether a plugin's claim to be a package of Nextly's own holds: only when a
 * package of that name is installed in the app, names itself so, and
 * declares a Nextly plugin. Anything else, including a name in the scope
 * that nothing installed backs, is unverified.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isVerifiedNextlyPackage } from "./plugin-label";

let app: string;

/** Install a package in the test app, with `manifest` as its package.json. */
function install(name: string, manifest: Record<string, unknown>): void {
  const folder = join(app, "node_modules", ...name.split("/"));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify(manifest));
}

beforeAll(() => {
  app = mkdtempSync(join(tmpdir(), "nextly-verified-package-"));
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app" }));
  install("@nextlyhq/plugin-real", {
    name: "@nextlyhq/plugin-real",
    nextly: { format: 1, plugin: { export: "realPlugin" } },
  });
  // As first-party plugins publish: an exports map that does not expose
  // ./package.json.
  install("@nextlyhq/plugin-exported", {
    name: "@nextlyhq/plugin-exported",
    exports: { ".": { import: "./dist/index.mjs" } },
    nextly: { format: 1, plugin: { export: "exportedPlugin" } },
  });
  install("@nextlyhq/not-a-plugin", { name: "@nextlyhq/not-a-plugin" });
  // A real plugin outside the scope: installed and declared, never Nextly's.
  install("@acme/plugin-real", {
    name: "@acme/plugin-real",
    nextly: { format: 1, plugin: { export: "acmePlugin" } },
  });
  install("@nextlyhq/misnamed", {
    name: "@acme/misnamed",
    nextly: { plugin: { export: "x" } },
  });
});

afterAll(() => {
  rmSync(app, { recursive: true, force: true });
});

describe("a plugin's claim to be Nextly's own", () => {
  it("holds for an installed @nextlyhq/ package that declares a plugin", () => {
    expect(isVerifiedNextlyPackage("@nextlyhq/plugin-real", app)).toBe(true);
  });

  it("holds for one whose exports map does not expose its package.json", () => {
    expect(isVerifiedNextlyPackage("@nextlyhq/plugin-exported", app)).toBe(
      true
    );
  });

  it.each([
    ["nothing installed under the name", "@nextlyhq/plugin-missing"],
    ["an installed package that declares no plugin", "@nextlyhq/not-a-plugin"],
    ["an installed package that names itself otherwise", "@nextlyhq/misnamed"],
    ["a name outside the scope", "@acme/plugin-real"],
    ["a name that only says Nextly", "Nextly Security"],
  ])("does not hold for %s", (_case, name) => {
    expect(isVerifiedNextlyPackage(name, app)).toBe(false);
  });
});
