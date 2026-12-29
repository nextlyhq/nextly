/**
 * Whether a plugin's claim to be a package of Nextly's own holds: only when a
 * package of that name is installed in the app, names itself so, and
 * declares a Nextly plugin, and the plugin was defined by that package's own
 * code. Anything else, including a name in the scope that nothing installed
 * backs, or a definition the app's own folder made under an installed
 * package's name, or one built without `definePlugin`, is unverified. Where
 * the file that defined a plugin cannot be told (no call site was read, or
 * code a Next.js build bundled), the installed package alone decides.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { definePlugin } from "./define-plugin";
import type { PluginDefinition } from "./plugin-context";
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

/**
 * A plugin named `name`, defined by a module written at `file` (under the test
 * app) that calls `definePlugin` itself, so the call site is that file.
 */
async function definedAt(
  file: string,
  name: string
): Promise<PluginDefinition> {
  const path = join(app, file);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    `export function make(definePlugin) {\n  return definePlugin({ name: ${JSON.stringify(name)}, version: "1.0.0" });\n}\n`
  );
  const module = (await import(pathToFileURL(path).href)) as {
    make: (define: typeof definePlugin) => PluginDefinition;
  };
  return module.make(definePlugin);
}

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

describe("a plugin's claim, read against the code that defined it", () => {
  it("does not hold for a definition the app's own folder made under an installed package's name", async () => {
    const handWritten = await definedAt(
      "plugins/@nextlyhq/plugin-real/index.mjs",
      "@nextlyhq/plugin-real"
    );
    expect(
      isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, handWritten)
    ).toBe(false);
  });

  it("holds for a definition made by the installed package's own code", async () => {
    const own = await definedAt(
      "node_modules/@nextlyhq/plugin-real/dist/index.mjs",
      "@nextlyhq/plugin-real"
    );
    expect(isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, own)).toBe(
      true
    );
  });

  it("keeps a definition's origin through a rename and a spread copy", async () => {
    const handWritten = await definedAt(
      "src/plugins/fake-real.mjs",
      "@nextlyhq/plugin-real"
    );
    const renamed = handWritten.rename?.({ notes: "fake_notes" });
    const copied = { ...handWritten };
    for (const definition of [renamed, copied]) {
      expect(
        isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, definition)
      ).toBe(false);
    }
  });

  it("lets the installed package decide where the defining code was bundled by a Next.js build", async () => {
    const bundled = await definedAt(
      ".next/server/chunks/412.mjs",
      "@nextlyhq/plugin-real"
    );
    expect(isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, bundled)).toBe(
      true
    );
    // The same chunk path, for a name nothing installed backs, never holds.
    const unbacked = await definedAt(
      ".next/server/chunks/413.mjs",
      "@nextlyhq/plugin-missing"
    );
    expect(
      isVerifiedNextlyPackage("@nextlyhq/plugin-missing", app, unbacked)
    ).toBe(false);
  });

  it("lets the installed package decide in a build output folder of any name, known by the files Next.js writes there", async () => {
    // A custom distDir: a production build writes BUILD_ID at its root, a
    // development build build-manifest.json.
    for (const [distDir, marker] of [
      [".next-e2e-prod", "BUILD_ID"],
      ["build-dev", "build-manifest.json"],
    ] as const) {
      mkdirSync(join(app, distDir), { recursive: true });
      writeFileSync(join(app, distDir, marker), "{}");
      const bundled = await definedAt(
        `${distDir}/server/chunks/414.mjs`,
        "@nextlyhq/plugin-real"
      );
      expect(
        isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, bundled)
      ).toBe(true);
    }
    // A folder with no such file is the app's own code, judged by its path.
    const own = await definedAt(
      "build-own/server/chunks/415.mjs",
      "@nextlyhq/plugin-real"
    );
    expect(isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, own)).toBe(
      false
    );
  });

  it("does not hold for a definition that never went through definePlugin", () => {
    // A definition built as a plain object, as code that skips definePlugin
    // would: it carries no record of where it was defined, and so no claim.
    const plain = { name: "@nextlyhq/plugin-real", version: "1.0.0" };
    expect(
      isVerifiedNextlyPackage(
        "@nextlyhq/plugin-real",
        app,
        plain as PluginDefinition
      )
    ).toBe(false);
  });

  it("lets the installed package decide where definePlugin ran but read no call site", () => {
    // Stack traces off: definePlugin still marks the definition as its own.
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 0;
    let traceless: PluginDefinition;
    try {
      traceless = definePlugin({
        name: "@nextlyhq/plugin-real",
        version: "1.0.0",
        nextly: ">=0.0.0",
      });
    } finally {
      Error.stackTraceLimit = limit;
    }
    expect(
      isVerifiedNextlyPackage("@nextlyhq/plugin-real", app, traceless)
    ).toBe(true);
  });
});
