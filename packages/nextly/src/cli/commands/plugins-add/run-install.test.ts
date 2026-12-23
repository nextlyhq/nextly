/**
 * What the install of `nextly plugins add` checks of the packages, and how it
 * runs the package manager: a plugin's own install scripts are named, so the
 * plugin is refused; a dependency's build script is said to run or not by
 * each package manager's own rule; and the package manager gets no input and
 * writes to standard error.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({
  calls: [] as { command: string; options: Record<string, unknown> }[],
}));

vi.mock("node:child_process", async importOriginal => {
  const { EventEmitter } = await import("node:events");
  return {
    ...(await importOriginal<typeof import("node:child_process")>()),
    spawn: (command: string, _args: string[], options: object) => {
      spawned.calls.push({ command, options: { ...options } });
      const child = new EventEmitter();
      setImmediate(() => child.emit("close", 0));
      return child;
    },
  };
});

import {
  buildInstallArgs,
  dependencyBuildScriptNote,
  installRuns,
  installScriptsOf,
  managerRunsBuildScript,
  runInstall,
} from "./run-install";

describe("installScriptsOf", () => {
  it("names each install script a package declares", () => {
    expect(
      installScriptsOf({
        scripts: {
          preinstall: "node pre.js",
          postinstall: "node post.js",
          build: "tsc",
          prepare: "tsc",
        },
      })
    ).toEqual(["preinstall", "postinstall"]);
  });

  it("names prepare and its hooks for a package installed from a folder, and only then", () => {
    const manifest = { scripts: { prepare: "tsc", postprepare: "node x.js" } };
    expect(installScriptsOf(manifest)).toEqual([]);
    expect(installScriptsOf(manifest, { fromFolder: true })).toEqual([
      "prepare",
      "postprepare",
    ]);
  });

  it("names the install a native build makes", () => {
    expect(installScriptsOf({ hasInstallScript: true })).toEqual(["install"]);
    expect(installScriptsOf({ gypfile: true })).toEqual(["install"]);
  });

  it("names none for a package without one", () => {
    expect(installScriptsOf({ scripts: { build: "tsc" } })).toEqual([]);
    expect(installScriptsOf({})).toEqual([]);
  });
});

describe("managerRunsBuildScript", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "nextly-run-install-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("pnpm runs one its onlyBuiltDependencies names, in pnpm-workspace.yaml", async () => {
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      "packages:\n  - .\nonlyBuiltDependencies:\n  - sharp\n  - 'esbuild'\nother: 1\n"
    );
    expect(managerRunsBuildScript("pnpm", root, "sharp")).toBe(true);
    expect(managerRunsBuildScript("pnpm", root, "esbuild")).toBe(true);
    expect(managerRunsBuildScript("pnpm", root, "better-sqlite3")).toBe(false);
  });

  it("pnpm runs one its allowBuilds allows, and not one it denies, over the older list", async () => {
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      "allowBuilds:\n  '@parcel/watcher': true\n  sharp: true\n  msgpackr-extract: false\nonlyBuiltDependencies:\n  - msgpackr-extract\n"
    );
    expect(managerRunsBuildScript("pnpm", root, "@parcel/watcher")).toBe(true);
    expect(managerRunsBuildScript("pnpm", root, "sharp")).toBe(true);
    expect(managerRunsBuildScript("pnpm", root, "msgpackr-extract")).toBe(
      false
    );
    expect(managerRunsBuildScript("pnpm", root, "esbuild")).toBe(false);
  });

  it("pnpm runs one its package.json's pnpm block names", async () => {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ pnpm: { onlyBuiltDependencies: ["sharp"] } })
    );
    expect(managerRunsBuildScript("pnpm", root, "sharp")).toBe(true);
    expect(managerRunsBuildScript("pnpm", root, "other")).toBe(false);
  });

  it("Bun runs one its trustedDependencies names", async () => {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ trustedDependencies: ["sharp"] })
    );
    expect(managerRunsBuildScript("bun", root, "sharp")).toBe(true);
    expect(managerRunsBuildScript("bun", root, "other")).toBe(false);
  });

  it("npm and Yarn run every dependency's", () => {
    expect(managerRunsBuildScript("npm", root, "anything")).toBe(true);
    expect(managerRunsBuildScript("yarn", root, "anything")).toBe(true);
  });

  it("words each in the plan", () => {
    const each = {
      name: "native-dep",
      version: "1.0.0",
      scripts: ["install"],
    };
    expect(dependencyBuildScriptNote("npm", { ...each, runs: true })).toBe(
      "native-dep@1.0.0, a dependency, has a build script (install), which npm runs when it installs it."
    );
    expect(dependencyBuildScriptNote("pnpm", { ...each, runs: false })).toBe(
      "native-dep@1.0.0, a dependency, has a build script (install), which pnpm leaves unrun: its allowBuilds (or onlyBuiltDependencies) does not allow it."
    );
  });
});

describe("runInstall", () => {
  it("gives the package manager no input, and its output to standard error", async () => {
    spawned.calls = [];
    expect(await runInstall("pnpm", ["add", "@acme/p@1.0.0"], "/x")).toEqual({
      code: 0,
      stopped: false,
    });
    expect(spawned.calls[0].options.stdio).toEqual(["ignore", 2, 2]);
    // In a group of its own, so a stop ends the scripts it started too.
    expect(spawned.calls[0].options.detached).toBe(
      process.platform !== "win32"
    );
  });
});

describe("buildInstallArgs", () => {
  it("uses `add` for pnpm/yarn and `install` for npm", () => {
    expect(buildInstallArgs("pnpm", "@acme/p", false)).toEqual([
      "add",
      "@acme/p",
    ]);
    expect(buildInstallArgs("yarn", "@acme/p", false)).toEqual([
      "add",
      "@acme/p",
    ]);
    expect(buildInstallArgs("npm", "@acme/p", false)).toEqual([
      "install",
      "@acme/p",
    ]);
    expect(buildInstallArgs("bun", "@acme/p", false)).toEqual([
      "add",
      "@acme/p",
    ]);
  });

  it("installs several packages in one run", () => {
    expect(
      buildInstallArgs("pnpm", ["@acme/p@1.0.0", "@acme/q@2.0.0"], false)
    ).toEqual(["add", "@acme/p@1.0.0", "@acme/q@2.0.0"]);
  });

  it("inserts the dev flag before the package", () => {
    expect(buildInstallArgs("pnpm", "@acme/p", true)).toEqual([
      "add",
      "-D",
      "@acme/p",
    ]);
    expect(buildInstallArgs("npm", "@acme/p", true)).toEqual([
      "install",
      "-D",
      "@acme/p",
    ]);
  });

  it("spells the exact flag each package manager records an exact version with", () => {
    const spec = "@nextlyhq/plugin-seo@0.0.2-alpha.91";
    expect(buildInstallArgs("npm", spec, false, true)).toEqual([
      "install",
      "--save-exact",
      spec,
    ]);
    expect(buildInstallArgs("pnpm", spec, false, true)).toEqual([
      "add",
      "--save-exact",
      spec,
    ]);
    expect(buildInstallArgs("bun", spec, false, true)).toEqual([
      "add",
      "--exact",
      spec,
    ]);
    expect(buildInstallArgs("yarn", spec, false, true)).toEqual([
      "add",
      "--exact",
      spec,
    ]);
  });

  it("puts the exact flag after the dev flag and before the packages", () => {
    expect(buildInstallArgs("pnpm", "@nextlyhq/p@1.0.0", true, true)).toEqual([
      "add",
      "-D",
      "--save-exact",
      "@nextlyhq/p@1.0.0",
    ]);
  });
});

describe("installRuns", () => {
  const plugin = {
    name: "@nextlyhq/plugin-seo",
    spec: "@nextlyhq/plugin-seo@0.0.2-alpha.91",
  };
  const helper = { name: "@acme/helper", spec: "@acme/helper@^1.0.0" };

  it("records Nextly's own packages exactly, in one run", () => {
    expect(
      installRuns("npm", [
        plugin,
        { name: "nextly", spec: "nextly@0.0.2-alpha.91" },
      ])
    ).toEqual([
      {
        specs: [plugin.spec, "nextly@0.0.2-alpha.91"],
        args: ["install", "--save-exact", plugin.spec, "nextly@0.0.2-alpha.91"],
      },
    ]);
  });

  it("installs any other package as the package manager records it by default", () => {
    expect(installRuns("pnpm", [helper])).toEqual([
      { specs: [helper.spec], args: ["add", helper.spec] },
    ]);
  });

  // A Labs package is the team's but not versioned with Nextly.
  it("counts only nextly and the @nextlyhq scope as Nextly's own", () => {
    const labs = {
      name: "@nextly-labs/notes",
      spec: "@nextly-labs/notes@0.1.0",
    };
    const lookAlike = {
      name: "nextly-plugin-seo",
      spec: "nextly-plugin-seo@1.0.0",
    };
    expect(installRuns("bun", [labs, lookAlike])).toEqual([
      {
        specs: [labs.spec, lookAlike.spec],
        args: ["add", labs.spec, lookAlike.spec],
      },
    ]);
  });

  // A package the plan shows at an exact version read from the registry is
  // recorded at that version, so a later install without the lockfile can't
  // move to one the fit and access checks never saw.
  it.each([
    ["npm", ["install", "--save-exact", "@acme/p@1.2.3"]],
    ["pnpm", ["add", "--save-exact", "@acme/p@1.2.3"]],
    ["yarn", ["add", "--exact", "@acme/p@1.2.3"]],
    ["bun", ["add", "--exact", "@acme/p@1.2.3"]],
  ] as const)(
    "records a package the plan shows exactly at that version with %s",
    (pm, args) => {
      expect(
        installRuns(pm, [
          { name: "@acme/p", spec: "@acme/p@1.2.3", exact: true },
        ])
      ).toEqual([{ specs: ["@acme/p@1.2.3"], args: [...args] }]);
    }
  );

  it("records exact and Nextly's own packages in one run, and a range read without the registry as the default records it", () => {
    expect(
      installRuns("pnpm", [
        { name: "@acme/p", spec: "@acme/p@1.2.3", exact: true },
        helper,
        plugin,
      ])
    ).toEqual([
      { specs: [helper.spec], args: ["add", helper.spec] },
      {
        specs: ["@acme/p@1.2.3", plugin.spec],
        args: ["add", "--save-exact", "@acme/p@1.2.3", plugin.spec],
      },
    ]);
  });

  it("splits a mix into two runs, the others first, with the dev flag on both", () => {
    expect(installRuns("yarn", [plugin, helper], true)).toEqual([
      { specs: [helper.spec], args: ["add", "-D", helper.spec] },
      { specs: [plugin.spec], args: ["add", "-D", "--exact", plugin.spec] },
    ]);
  });
});
