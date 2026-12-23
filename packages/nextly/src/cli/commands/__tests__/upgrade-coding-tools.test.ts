/**
 * The last step of `nextly upgrade`: the coding tools' Nextly entries brought up to date by the
 * release just installed.
 *
 * - where a tool's files hold what Nextly set up, the project's own `nextly` bin is run with Node,
 *   `agents setup --refresh --yes`, in the project;
 * - where nothing was set up, nothing runs; a dry run only says it would;
 * - a refresh that fails leaves a line saying how to run it again, and the upgrade done.
 *
 * What separates a correct step from a plausible broken one: the refresh run in this process (the
 * release being replaced) rather than the project's new bin, a refresh started in a project that
 * never set up a coding tool, and a failure that ends the upgrade after its packages moved.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  refreshCodingTools,
  type CodingToolsRefreshDeps,
} from "../upgrade-coding-tools";

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-upgrade-tools-"));
  mkdirSync(join(project, "node_modules", "nextly"), { recursive: true });
  writeFileSync(
    join(project, "node_modules", "nextly", "package.json"),
    JSON.stringify({
      name: "nextly",
      version: "0.0.2-alpha.96",
      bin: { nextly: "./dist/cli/nextly.mjs" },
    })
  );
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function world(code = 0) {
  const seen = {
    runs: [] as { args: readonly string[]; cwd: string }[],
    logs: [] as string[],
    warnings: [] as string[],
  };
  const deps: CodingToolsRefreshDeps = {
    runNode: async (args, cwd) => {
      seen.runs.push({ args, cwd });
      return code;
    },
    log: line => seen.logs.push(line),
    warn: line => seen.warnings.push(line),
  };
  return { deps, seen };
}

/** A project whose Claude Code MCP file holds Nextly's server. */
function setUp(): void {
  writeFileSync(
    join(project, ".mcp.json"),
    JSON.stringify({
      mcpServers: { nextly: { command: "npx", args: ["nextly", "mcp"] } },
    })
  );
}

describe("the coding tools' refresh after an upgrade", () => {
  it("runs the project's new nextly bin with Node, where a tool was set up", async () => {
    setUp();
    const { deps, seen } = world();
    await refreshCodingTools(project, false, deps);
    expect(seen.runs).toEqual([
      {
        args: [
          join(project, "node_modules", "nextly", "dist", "cli", "nextly.mjs"),
          "agents",
          "setup",
          "--refresh",
          "--yes",
        ],
        cwd: project,
      },
    ]);
    expect(seen.warnings).toEqual([]);
  });

  it("runs nothing where no tool was set up, and only says it would on a dry run", async () => {
    const quiet = world();
    await refreshCodingTools(project, false, quiet.deps);
    expect(quiet.seen.runs).toEqual([]);

    setUp();
    const dry = world();
    await refreshCodingTools(project, true, dry.deps);
    expect(dry.seen.runs).toEqual([]);
    expect(dry.seen.logs).toEqual([
      "Then `npx nextly agents setup --refresh` would bring the coding tools' Nextly entries up to date with the new release.",
    ]);
  });

  it("says how to run it again when the refresh fails, and ends the upgrade done", async () => {
    setUp();
    const { deps, seen } = world(1);
    await expect(
      refreshCodingTools(project, false, deps)
    ).resolves.toBeUndefined();
    expect(seen.warnings).toEqual([
      "Bringing the coding tools' Nextly entries up to date ended with exit code 1; the packages have moved. Run `npx nextly agents setup --refresh` to try again.",
    ]);
  });
});
