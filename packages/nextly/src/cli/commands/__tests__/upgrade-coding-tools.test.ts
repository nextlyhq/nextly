/**
 * The last step of `nextly upgrade` and `nextly plugins add`: the coding tools' Nextly entries
 * brought up to date by the release installed, and how that ended.
 *
 * - where Nextly's record shows a tool was set up, the project's own `nextly` bin is run with Node,
 *   `agents setup --refresh --yes --json`, in the project, given the run's `--config` as the file
 *   the run read (a relative one from the project folder, made absolute); it ends `refreshed` with
 *   each file the refresh wrote and each rule it changed, from its document, said line by line;
 * - where nothing was set up, nothing runs (`not-set-up`), and after a plugin a line says how to set
 *   the tools up; a dry run only says it would (`would-refresh`); without a bin it says so (`no-bin`);
 * - a refresh that fails, or a step that stops on an error, ends `failed` with the code, never
 *   throws, and leaves a line that promises no command an older release lacks;
 * - the child's standard input is closed, so it can never wait on a question, and its standard
 *   output is read for the document.
 *
 * What separates a correct step from a plausible broken one: the refresh run in this process (the
 * release being replaced) rather than the project's new bin, a refresh started in a project that
 * never set up a coding tool, a failure that ends the upgrade after its packages moved or goes
 * unreported, a relative configuration the child would read from another folder, rule changes
 * that go unsaid, and a child that inherits a terminal it could wait on.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

/** One file in a refresh's document, as `nextly agents setup --json` reports it. */
interface DocumentFile {
  file: string;
  written: boolean;
  changes: { action: string; what: string }[];
  status?: string;
  byHand?: string[] | null;
}

/** A refresh's document, its tools' files given, and what it left alone and any drift left. */
function documentWith(
  files: readonly DocumentFile[],
  errors: readonly { code: string }[] = [],
  rest: {
    skipped?: { file: string; why: string }[];
    leftAlone?: { file: string; why: string }[];
    drift?: string | null;
  } = {}
): string {
  return JSON.stringify({
    schema: "nextly.agents.setup/1",
    ok: errors.length === 0,
    result: {
      tools: [
        {
          id: "claude-code",
          files: files.map(file => ({
            status: file.written ? "edit" : "up to date",
            byHand: null,
            ...file,
          })),
        },
      ],
      skipped: rest.skipped ?? [],
      leftAlone: rest.leftAlone ?? [],
      drift: rest.drift ?? null,
    },
    errors,
  });
}

/** A refresh that wrote Claude Code's settings: one rule added, one taken out. */
const ONE_FILE_CHANGED = documentWith([
  { file: ".mcp.json", written: false, changes: [] },
  {
    file: ".claude/settings.json",
    written: true,
    changes: [
      {
        action: "add",
        what: "allow Bash(npx --no nextly forms list *)",
      },
      {
        action: "remove",
        what: "allow Bash(npx --no nextly forms *)",
      },
    ],
  },
]);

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
        return { code: 0, stdout: ONE_FILE_CHANGED };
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
  it("runs the project's new nextly bin with Node, given the upgrade's config, and says each rule it changed", async () => {
    setUp();
    const { deps, seen } = world();
    const ended = await refreshCodingTools(
      {
        projectDir: project,
        dryRun: false,
        after: "upgrade",
        configPath: "config/nextly.config.ts",
      },
      deps
    );
    const changes = [
      { action: "add", what: "allow Bash(npx --no nextly forms list *)" },
      { action: "remove", what: "allow Bash(npx --no nextly forms *)" },
    ];
    expect(ended).toEqual({
      kind: "refreshed",
      files: [{ file: ".claude/settings.json", changes }],
      leftAlone: [],
      drift: null,
    });
    expect(seen.runs).toEqual([
      {
        args: [
          BIN(),
          "agents",
          "setup",
          "--refresh",
          "--yes",
          "--json",
          "--config",
          // As the run read it: from the project folder, whatever folder the child starts in.
          join(project, "config", "nextly.config.ts"),
        ],
        cwd: project,
      },
    ]);
    expect(seen.logs).toEqual([
      "Coding tools: Nextly's entries brought up to date:",
      "  .claude/settings.json:",
      "    + allow Bash(npx --no nextly forms list *)",
      "    - allow Bash(npx --no nextly forms *)",
    ]);
    expect(seen.warnings).toEqual([]);
  });

  it("says the entries are up to date where the refresh wrote nothing", async () => {
    setUp();
    const { deps, seen } = world(async () => ({
      code: 0,
      stdout: documentWith([
        { file: ".mcp.json", written: false, changes: [] },
      ]),
    }));
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false, after: "plugin" },
        deps
      )
    ).toEqual({ kind: "refreshed", files: [], leftAlone: [], drift: null });
    expect(seen.logs).toEqual([
      "Coding tools: Nextly's entries are up to date.",
    ]);
  });

  it("says each file the refresh left alone, and the drift it left, never that the entries are up to date", async () => {
    setUp();
    const drift =
      "Your coding tools' Nextly server is set to 0.0.2-alpha.95, but this project has 0.0.2-alpha.96. Run `npx --no nextly agents setup --refresh`.";
    const { deps, seen } = world(async () => ({
      code: 0,
      stdout: documentWith(
        [
          {
            file: ".codex/config.toml",
            written: false,
            changes: [],
            status:
              "left alone: Nextly can't edit it: its args are not on one line",
            byHand: ["[mcp_servers.nextly]"],
          },
        ],
        [],
        {
          skipped: [
            {
              file: ".cursor/mcp.json",
              why: "not set up by Nextly (it isn't on Nextly's record); run `nextly agents setup` to take it over",
            },
          ],
          leftAlone: [
            {
              file: ".mcp.json",
              why: ".claude is a link, which may lead outside the project",
            },
          ],
          drift,
        }
      ),
    }));
    const ended = await refreshCodingTools(
      { projectDir: project, dryRun: false, after: "upgrade" },
      deps
    );
    expect(ended).toEqual({
      kind: "refreshed",
      files: [],
      leftAlone: [
        {
          file: ".cursor/mcp.json",
          why: "not set up by Nextly (it isn't on Nextly's record); run `nextly agents setup` to take it over",
        },
        {
          file: ".mcp.json",
          why: ".claude is a link, which may lead outside the project",
        },
        {
          file: ".codex/config.toml",
          why: "Nextly can't edit it: its args are not on one line",
        },
      ],
      drift,
    });
    expect(seen.logs).toEqual([]);
    expect(seen.warnings).toEqual([
      "Coding tools: .cursor/mcp.json left alone: not set up by Nextly (it isn't on Nextly's record); run `nextly agents setup` to take it over.",
      "Coding tools: .mcp.json left alone: .claude is a link, which may lead outside the project.",
      "Coding tools: .codex/config.toml left alone: Nextly can't edit it: its args are not on one line.",
      "Run `npx --no nextly agents setup --refresh` to see what to add by hand to a file Nextly can't edit.",
      drift,
    ]);
  });

  it("after a plugin, with no tool set up, says how to set them up and runs nothing", async () => {
    const { deps, seen } = world();
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false, after: "plugin" },
        deps
      )
    ).toEqual({ kind: "not-set-up" });
    expect(seen.runs).toEqual([]);
    expect(seen.logs).toEqual([
      "No coding tool here was set up by Nextly. `npx --no nextly agents setup` sets them up, with this plugin's commands.",
    ]);
  });

  it("runs nothing where no tool was set up, only says it would on a dry run, and says when there is no bin", async () => {
    const quiet = world();
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false, after: "upgrade" },
        quiet.deps
      )
    ).toEqual({
      kind: "not-set-up",
    });
    expect(quiet.seen.runs).toEqual([]);

    setUp();
    const dry = world();
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: true, after: "upgrade" },
        dry.deps
      )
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
        { projectDir: project, dryRun: false, after: "upgrade" },
        bare.deps
      )
    ).toEqual({
      kind: "no-bin",
    });
    expect(bare.seen.warnings).toHaveLength(1);
  });

  it("ends failed with the code, without promising an older release a command, and never throws", async () => {
    setUp();
    const failed = world(async () => ({
      code: 3,
      stdout: documentWith([], [{ code: "AGENTS_NOT_A_PROJECT" }]),
    }));
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false, after: "upgrade" },
        failed.deps
      )
    ).toEqual({
      kind: "failed",
      code: 3,
    });
    expect(failed.seen.warnings).toEqual([
      "Bringing the coding tools' Nextly entries up to date ended with exit code 3 (AGENTS_NOT_A_PROJECT); the packages have moved. If this release has `nextly agents setup`, run `npx --no nextly agents setup --refresh` to bring the coding tools' Nextly entries up to date.",
    ]);

    // After a plugin the release running has the command, so the line simply names it.
    const afterPlugin = world(async () => ({ code: 0, stdout: "not json" }));
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false, after: "plugin" },
        afterPlugin.deps
      )
    ).toEqual({ kind: "failed", code: "OUTPUT_UNREADABLE" });
    expect(afterPlugin.seen.warnings).toEqual([
      "Bringing the coding tools' Nextly entries up to date finished without a document Nextly can read; the plugin is added. Run `npx --no nextly agents setup --refresh` to bring the coding tools' Nextly entries up to date.",
    ]);

    const stopped = world(async () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });
    expect(
      await refreshCodingTools(
        { projectDir: project, dryRun: false, after: "upgrade" },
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

  it.skipIf(process.platform === "win32")(
    "stops the refresh when the command is told to stop, waits for it, then ends as interrupted",
    async () => {
      // A refresh still at work: it would write a file a moment from now.
      const late = join(project, "written-late.txt");
      const script = join(project, "slow-refresh.cjs");
      writeFileSync(
        script,
        `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(late)}, "late"), 1500);\n`
      );
      const before = process.listeners("SIGTERM");
      // Each end as interrupted, with what the refresh followed, for the line it ends on.
      const interrupted: string[] = [];
      const running = nodeRunner(undefined, async after => {
        interrupted.push(after);
      })([script], project, "upgrade");
      // The command is told to stop: the listener the watch added, called as the signal would.
      const added = process
        .listeners("SIGTERM")
        .filter(listener => !before.includes(listener));
      expect(added).toHaveLength(1);
      (added[0] as (signal: string) => void)("SIGTERM");
      const ran = await running;
      expect(ran.code).not.toBe(0);
      expect(interrupted).toEqual(["upgrade"]);
      // It ended with the command: nothing is written after.
      await new Promise(resolve => setTimeout(resolve, 2000));
      expect(existsSync(late)).toBe(false);
      // And the command listens no more once it has ended.
      expect(process.listeners("SIGTERM")).toEqual(before);
    },
    15_000
  );

  it("runs the child with its standard input closed, reading its standard output", async () => {
    // A script that ends 7 at the end of its input: with input closed, at once.
    const script = join(project, "reads-input.cjs");
    writeFileSync(
      script,
      'process.stdout.write("the document"); process.stdin.on("end", () => process.exit(7)); process.stdin.resume(); setTimeout(() => process.exit(9), 5000);\n'
    );
    expect(
      (
        await nodeRunner(["ignore", "ignore", "ignore"])(
          [script],
          project,
          "upgrade"
        )
      ).code
    ).toBe(7);
    // The runner's own default closes it too, and reads what the child wrote.
    expect(await nodeRunner()([script], project, "upgrade")).toEqual({
      code: 7,
      stdout: "the document",
    });
  });
});
