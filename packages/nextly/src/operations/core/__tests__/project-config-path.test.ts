/**
 * The project commands built from the operation list read the configuration file `--config`
 * names, as every command does, not the one found in the project folder: `plugins list`,
 * `plugins info`, `plugins search`, `info` and `commands`.
 *
 * Run through the real program in a project folder holding two configuration files that register
 * different plugins: `nextly.config.ts`, the one the search finds, and `other.config.ts`. Each
 * file's module is the bundler's answer, stubbed per file, so what is under test is which file a
 * run asks for.
 *
 * What would separate a correct command from a plausible broken one: a run that takes the found
 * file whatever `--config` says, which answers the same with and without it. Each case is paired
 * with the run without `--config`, which must answer differently.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearConfigCache } from "../../../cli/utils/config-loader";

import { runProgram } from "./run-program";

/** Each configuration file's module, by its file name. */
const modules = vi.hoisted(() => ({
  byFile: {} as Record<string, unknown>,
}));

vi.mock("../../../cli/utils/config-bundler", () => ({
  bundleAndRequire: (options: { filepath: string }) =>
    Promise.resolve({
      mod: { default: modules.byFile[basename(options.filepath)] ?? {} },
      dependencies: [],
    }),
}));

/** A plugin as a configuration registers it, contributing nothing. */
function plugin(name: string) {
  return { name, version: "1.0.0", nextly: ">=0.0.0", contributes: {} };
}

let home = "";
let project = "";

beforeEach(() => {
  home = process.cwd();
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-config-path-")));
  for (const file of ["nextly.config.ts", "other.config.ts"]) {
    writeFileSync(join(project, file), "export default {};\n");
  }
  writeFileSync(
    join(project, "package.json"),
    '{ "name": "config-path", "private": true }\n'
  );
  modules.byFile = {
    "nextly.config.ts": { plugins: [plugin("@acme/found")] },
    "other.config.ts": { plugins: [plugin("@acme/named")] },
  };
  process.chdir(project);
  clearConfigCache();
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${join(project, "site.db")}`);
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
});

afterEach(() => {
  process.chdir(home);
  rmSync(project, { recursive: true, force: true });
  clearConfigCache();
  vi.unstubAllEnvs();
});

/** The result of the one JSON document `nextly <args> --json` wrote, once it ended with 0. */
async function resultOf(args: readonly string[]): Promise<unknown> {
  const run = await runProgram([...args, "--json"]);
  expect(run.code, run.stderr).toBe(0);
  return (JSON.parse(run.stdout.trim()) as { result: unknown }).result;
}

const NAMED = ["--config", "other.config.ts"];

describe("--config, given to a project command", () => {
  it("plugins list lists the named file's plugins", async () => {
    const names = (result: unknown) =>
      (result as { items: { name: string }[] }).items.map(item => item.name);
    expect(names(await resultOf(["plugins", "list"]))).toEqual(["@acme/found"]);
    expect(names(await resultOf(["plugins", "list", ...NAMED]))).toEqual([
      "@acme/named",
    ]);
  });

  it("plugins info finds a plugin only the named file registers", async () => {
    const found = await runProgram(["plugins", "info", "@acme/named"]);
    expect(found.code).toBe(1);
    expect(found.stderr).toContain("PLUGIN_NOT_FOUND");
    expect(
      await resultOf(["plugins", "info", "@acme/named", ...NAMED])
    ).toMatchObject({ name: "@acme/named" });
  });

  it("plugins search reads the named file, refusing one that isn't there", async () => {
    await resultOf(["plugins", "search"]);
    const run = await runProgram([
      "plugins",
      "search",
      "--config",
      "missing.config.ts",
    ]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("CONFIG_NOT_FOUND");
  });

  it("info names the named file and its plugins", async () => {
    expect(await resultOf(["info"])).toMatchObject({
      config: "nextly.config.ts",
      plugins: [{ name: "@acme/found" }],
    });
    expect(await resultOf(["info", ...NAMED])).toMatchObject({
      config: "other.config.ts",
      plugins: [{ name: "@acme/named" }],
    });
  });

  it("commands lists for the named file", async () => {
    expect(await resultOf(["commands"])).toMatchObject({
      scope: { kind: "project", config: "nextly.config.ts" },
    });
    expect(await resultOf(["commands", ...NAMED])).toMatchObject({
      scope: { kind: "project", config: "other.config.ts" },
    });
  });
});
