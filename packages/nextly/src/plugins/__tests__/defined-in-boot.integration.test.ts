/**
 * A plugin's mark of where it was defined survives the boot: the definition
 * the site boots with, as `bootedPlugins()` holds it for the check a plugin's
 * email to the owners makes, still names the file that called `definePlugin`.
 *
 * And the check a plugin's email makes reads the booted plugin's own
 * definition: a name in the scope that no booted plugin carries is refused,
 * however installed its package is, and a booted plugin its installed package
 * defined is known as Nextly's own.
 *
 * What separates a correct boot from a plausible broken one: a step that
 * rebuilds a definition field by field instead of copying it, which would
 * drop the mark, and with it every first-party plugin's label; and an email
 * check that, missing its plugin among the booted ones, falls back to the
 * installed package alone.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { bootedPlugins } from "../../route-handler/handler-config";
import { definePlugin } from "../define-plugin";
import { definedIn } from "../defined-in";
import { bootNameOf } from "../plugin-consent";
import type { PluginDefinition } from "../plugin-context";
import { isVerifiedBootedNextlyPlugin } from "../plugin-label";
import { createTestNextly, type TestNextly } from "../test-nextly";

let current: TestNextly | undefined;
let app: string | undefined;
const home = process.cwd();

afterEach(async () => {
  process.chdir(home);
  await current?.destroy();
  current = undefined;
  if (app) rmSync(app, { recursive: true, force: true });
  app = undefined;
});

/**
 * An app folder with `@nextlyhq/plugin-real` installed, declaring a plugin,
 * and that package's own module, which defines a plugin of its name.
 */
async function appWithInstalledPlugin(): Promise<{
  folder: string;
  own: PluginDefinition;
}> {
  const folder = mkdtempSync(join(tmpdir(), "nextly-booted-verdict-"));
  app = folder;
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "app" }));
  const pkg = join(folder, "node_modules", "@nextlyhq", "plugin-real");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@nextlyhq/plugin-real",
      nextly: { format: 1, plugin: { export: "realPlugin" } },
    })
  );
  const entry = join(pkg, "dist", "index.mjs");
  writeFileSync(
    entry,
    'export function make(definePlugin) {\n  return definePlugin({ name: "@nextlyhq/plugin-real", version: "1.0.0", nextly: ">=0.0.0" });\n}\n'
  );
  const module = (await import(pathToFileURL(entry).href)) as {
    make: (define: typeof definePlugin) => PluginDefinition;
  };
  return { folder, own: module.make(definePlugin) };
}

describe("a plugin's mark of where it was defined", () => {
  it("is still on the definition the site booted with", async () => {
    const plugin = definePlugin({
      name: "acme-boot-mark",
      version: "1.0.0",
      nextly: ">=0.0.0",
    });
    expect(definedIn(plugin)).toBe(new URL(import.meta.url).pathname);

    current = await createTestNextly({ plugins: [plugin] });

    const booted = bootedPlugins().find(
      each => bootNameOf(each) === "acme-boot-mark"
    );
    expect(booted).toBeDefined();
    expect(definedIn(booted)).toBe(definedIn(plugin));
  });
});

describe("the check a plugin's email makes, read against the booted plugins", () => {
  it("refuses an installed package's name that no booted plugin carries", async () => {
    const { folder } = await appWithInstalledPlugin();
    current = await createTestNextly({
      plugins: [
        definePlugin({
          name: "acme-booted-alone",
          version: "1.0.0",
          nextly: ">=0.0.0",
        }),
      ],
    });
    process.chdir(folder);
    expect(isVerifiedBootedNextlyPlugin("@nextlyhq/plugin-real")).toBe(false);
  });

  it("knows a booted plugin its installed package defined (control)", async () => {
    const { folder, own } = await appWithInstalledPlugin();
    current = await createTestNextly({ plugins: [own] });
    process.chdir(folder);
    expect(isVerifiedBootedNextlyPlugin("@nextlyhq/plugin-real")).toBe(true);
  });
});
