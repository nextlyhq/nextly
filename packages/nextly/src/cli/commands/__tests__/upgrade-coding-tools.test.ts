/**
 * The last step of `nextly upgrade`: the coding tools' Nextly entries brought up to date by the
 * release just installed, and how that ended.
 *
 * - where Nextly's record shows a tool was set up, the project's own `nextly` bin is run with Node,
 *   `agents setup --refresh --yes`, in the project, given the upgrade's `--config`; it ends
 *   `refreshed`;
 * - where nothing was set up, nothing runs (`not-set-up`); a dry run only says it would
 *   (`would-refresh`); without a bin it says so (`no-bin`);
 * - a refresh that fails, or a step that stops on an error, ends `failed` with the code, never
 *   throws, and leaves a line that promises no command an older release lacks;
 * - the child's standard input is closed, so it can never wait on a question.
 *
 * What separates a correct step from a plausible broken one: the refresh run in this process (the
 * release being replaced) rather than the project's new bin, a refresh started in a project that
 * never set up a coding tool, a failure that ends the upgrade after its packages moved or goes
 * unreported, and a child that inherits a terminal it could wait on.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  nodeRunner,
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

function world(runNode?: CodingToolsRefreshDeps["runNode"]) {
  const seen = {
    runs: [] as { args: readonly string[]; cwd: string }[],
    logs: [] as string[],
    warnings: [] as string[],
  };
  const deps: CodingToolsRefreshDeps = {
    runNode:
      runNode ??
      (async (args, cwd) => {
        seen.runs.push({ args, cwd });
        return 0;
      }),
    log: line => seen.logs.push(line),
    warn: line => seen.warnings.push(line),
  };
  return { deps, seen };
}

/** A project whose record shows Nextly set up Claude Code. */
function setUp(): void {
  writeFileSync(
    join(project, ".nextly-agents.json"),
    JSON.stringify({
      version: 1,
      files: { ".mcp.json": { mcpServers: ["nextly"] } },
    })
  );
}

const BIN = () =>
  join(project, "node_modules", "nextly", "dist", "cli", "nextly.mjs");

describe("the coding tools' refresh after an upgrade", () => {
  it("runs the project's new nextly bin with Node, given the upgrade's config, where a tool was set up", async () => {
    setUp();
    const { deps, seen } = world();
    const ended = await refreshCodingTools(
      {
        projectDir: project,
        dryRun: false,
        configPath: "config/nextly.config.ts",
      },
      deps
    );
    expect(ended).toEqual({ kind: "refreshed" });
    expect(seen.runs).toEqual([
      {
        args: [
          BIN(),
          "agents",
          "setup",
          "--refresh",
          "--yes",
          "--config",
          "config/nextly.config.ts",
        ],
        cwd: project,
      },
    ]);
    expect(seen.warnings).toEqual([]);
  });

  it("runs nothing where no tool was set up, only says it would on a dry run, and says when there is no bin", async () => {
    const quiet = world();
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false },
        quiet.deps
      )
    ).toEqual({
      kind: "not-set-up",
    });
    expect(quiet.seen.runs).toEqual([]);

    setUp();
    const dry = world();
    expect(
      await refreshCodingTools({ projectDir: project, dryRun: true }, dry.deps)
    ).toEqual({
      kind: "would-refresh",
    });
    expect(dry.seen.runs).toEqual([]);
    expect(dry.seen.logs).toEqual([
      "Then `npx --no nextly agents setup --refresh` would bring the coding tools' Nextly entries up to date with the new release.",
    ]);

    rmSync(join(project, "node_modules"), { recursive: true });
    const bare = world();
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false },
        bare.deps
      )
    ).toEqual({
      kind: "no-bin",
    });
    expect(bare.seen.warnings).toHaveLength(1);
  });

  it("ends failed with the code, without promising an older release a command, and never throws", async () => {
    setUp();
    const failed = world(async () => 3);
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false },
        failed.deps
      )
    ).toEqual({
      kind: "failed",
      code: 3,
    });
    expect(failed.seen.warnings).toEqual([
      "Bringing the coding tools' Nextly entries up to date ended with exit code 3; the packages have moved. If this release has `nextly agents setup`, run `npx --no nextly agents setup --refresh` to bring the coding tools' Nextly entries up to date.",
    ]);

    const stopped = world(async () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false },
        stopped.deps
      )
    ).toEqual({
      kind: "failed",
      code: "EACCES",
    });
    expect(stopped.seen.warnings[0]).toMatch(
      /stopped \(EACCES\); the packages have moved/
    );
  });

  it("runs the child with its standard input closed", async () => {
    // A script that ends 7 at the end of its input: with input closed, at once.
    const script = join(project, "reads-input.cjs");
    writeFileSync(
      script,
      'process.stdin.on("end", () => process.exit(7)); process.stdin.resume(); setTimeout(() => process.exit(9), 5000);\n'
    );
    expect(
      await nodeRunner(["ignore", "ignore", "ignore"])([script], project)
    ).toBe(7);
    // The runner's own default closes it too.
    expect(await nodeRunner()([script], project)).toBe(7);
  });
});
