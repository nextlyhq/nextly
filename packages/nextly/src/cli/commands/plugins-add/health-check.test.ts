/**
 * The health check `nextly plugins add` counts the run done by: the config
 * loads and registers the plugin and each plugin it requires, the types are
 * current, and on a database the run applied the plugin to, nothing is
 * pending and the plugin is recorded installed. `nextly doctor` is reported
 * as not run. The config loader, the database and the types are stood in
 * for: the loader as it answers for a config file's text.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  runHealthCheck,
  unappliedMigrations,
  type HealthCheckInput,
} from "./health-check";

/** The plugins each config text registers, as the loader would read them. */
const loaded = vi.hoisted(() => ({
  configs: new Map<string, unknown[]>(),
  // Whether the workflows' names were published before the types were made.
  published: false,
}));

// Generation stood in for: the types it makes carry the workflows' names
// only once they are published, as the real generator reads them.
vi.mock("../generate-types", () => ({
  publishConfiguredWorkflows: async () => {
    loaded.published = true;
    return true;
  },
  generationRecordsOf: async () => ({
    collections: [{ slug: "posts" }],
    singles: [],
    components: [],
    userFields: [],
  }),
  writesModuleDeclaration: () => false,
}));

vi.mock("../../utils/write-generated-types", () => ({
  generateTypesFile: ({ cwd }: { cwd: string }) => ({
    path: `${cwd}/nextly-types.ts`,
    code: loaded.published ? "with the workflows\n" : "without them\n",
  }),
}));

vi.mock("../../utils/config-loader", async () => ({
  ...(await vi.importActual<typeof import("../../utils/config-loader")>(
    "../../utils/config-loader"
  )),
  loadConfig: async ({ cwd }: { cwd: string }) => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(`${cwd}/nextly.config.ts`, "utf8");
    const plugins = loaded.configs.get(text);
    if (plugins === undefined) throw new Error("The config did not parse.");
    return {
      config: {
        plugins,
        typescript: { outputFile: "./nextly-types.ts" },
      },
    };
  },
}));

const NOTES = {
  name: "@acme/notes",
  version: "1.0.0",
  nextly: "*",
  dependsOn: { "@acme/base": "*" },
};
const BASE = { name: "@acme/base", version: "1.0.0", nextly: "*" };

/** A config text registering `plugins`, which the stand-in loader answers with them. */
function configOf(...plugins: unknown[]): string {
  const text = `export default { plugins: ${JSON.stringify(plugins)} };\n`;
  loaded.configs.set(text, plugins);
  return text;
}

describe("runHealthCheck", () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "nextly-health-check-"));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const check = (more: Partial<HealthCheckInput> = {}) =>
    runHealthCheck({
      cwd,
      pluginName: "@acme/notes",
      database: "applied",
      typesCurrent: async () => true,
      readDatabase: async () => ({ pending: [], installed: true }),
      ...more,
    });

  const outcomes = (result: Awaited<ReturnType<typeof check>>) =>
    Object.fromEntries(result.checks.map(each => [each.check, each.outcome]));

  it("passes when every part holds, with doctor not run", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), configOf(BASE, NOTES));
    const result = await check();
    expect(result.passed).toBe(true);
    expect(outcomes(result)).toEqual({
      "config-loads": "passed",
      "plugin-registered": "passed",
      "required-plugins": "passed",
      "types-current": "passed",
      "no-pending-migrations": "passed",
      "recorded-installed": "passed",
      doctor: "not-run",
    });
  });

  it("fails when the config does not load, and runs nothing after it", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), "export default {;\n");
    const result = await check();
    expect(result.passed).toBe(false);
    expect(outcomes(result)["config-loads"]).toBe("failed");
    expect(outcomes(result)["types-current"]).toBe("not-run");
  });

  it("fails when a plugin it requires is not registered", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), configOf(NOTES));
    const result = await check();
    expect(result.passed).toBe(false);
    expect(
      result.checks.find(each => each.check === "required-plugins")
    ).toEqual({
      check: "required-plugins",
      outcome: "failed",
      detail: "It requires @acme/base, which the config does not register.",
    });
  });

  it("fails when the types are not current", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), configOf(BASE, NOTES));
    const result = await check({ typesCurrent: async () => false });
    expect(result.passed).toBe(false);
    expect(outcomes(result)["types-current"]).toBe("failed");
  });

  it("fails when a migration is pending, or the plugin is not recorded installed", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), configOf(BASE, NOTES));
    const result = await check({
      readDatabase: async () => ({
        pending: ["plugin:@acme/notes/001_notes"],
        installed: false,
      }),
    });
    expect(result.passed).toBe(false);
    expect(outcomes(result)["no-pending-migrations"]).toBe("failed");
    expect(outcomes(result)["recorded-installed"]).toBe("failed");
  });

  it("passes a plugin that is switched off and not installed yet, with a warning", async () => {
    await writeFile(
      join(cwd, "nextly.config.ts"),
      configOf(BASE, { ...NOTES, enabled: false })
    );
    const readDatabase = (pending: string[]) => async () => ({
      pending,
      installed: false,
    });
    const result = await check({ readDatabase: readDatabase([]) });
    expect(result.passed).toBe(true);
    expect(
      result.checks.find(each => each.check === "recorded-installed")
    ).toEqual({
      check: "recorded-installed",
      outcome: "warned",
      detail: "@acme/notes is switched off, so its install is not finished.",
    });
    // Its tables are made whether it is on or off, so a migration left over still fails.
    const owed = await check({
      readDatabase: readDatabase(["plugin:@acme/notes/001_notes"]),
    });
    expect(owed.passed).toBe(false);
  });

  it("publishes the workflows' names before it makes the types it compares", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), configOf(BASE, NOTES));
    await writeFile(join(cwd, "nextly-types.ts"), "with the workflows\n");
    // As a step since (the database step's boot) left them cleared.
    loaded.published = false;
    const result = await runHealthCheck({
      cwd,
      pluginName: "@acme/notes",
      database: "applied",
      readDatabase: async () => ({ pending: [], installed: true }),
    });
    expect(
      result.checks.find(each => each.check === "types-current")?.outcome
    ).toBe("passed");
  });

  it("counts a migration that failed or stopped part way as not applied", () => {
    expect(
      unappliedMigrations([
        { filename: "a", status: "applied" },
        { filename: "b", status: "pending" },
        { filename: "c", status: "failed" },
        { filename: "d", status: "unfinished" },
        { filename: "e", status: "applied (modified)" },
      ])
    ).toEqual(["b", "c", "d"]);
  });

  it("leaves the database parts to the build where the run left the database to it", async () => {
    await writeFile(join(cwd, "nextly.config.ts"), configOf(BASE, NOTES));
    const result = await check({
      database: "left-to-build",
      readDatabase: async () => {
        throw new Error("the database is not read");
      },
    });
    expect(result.passed).toBe(true);
    expect(outcomes(result)["recorded-installed"]).toBe("left-to-build");
  });
});
