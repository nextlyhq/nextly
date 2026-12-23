/**
 * `nextly agents setup` in a project on disk, its outside world (the terminal, the package
 * manager) stood in for, core's real operation list behind its rules.
 *
 * - with Claude Code, Grok Build (formerly Cursor) and Codex found, the one question shows every
 *   file and every entry and rule, the package to add, Grok Build's allowlist warning and what
 *   the rules are and are not; the question is asked with "yes" pre-selected;
 * - answered yes: the package is added first, at the project's version of nextly, then each
 *   tool's MCP file runs `npx --no nextly mcp` and each rules file holds its rules; nothing outside
 *   the project changes, and a file reached through a link is left alone;
 * - `--tools none` writes and adds nothing; nobody to ask (no terminal, or `--json`) without
 *   `--yes` refuses after the plan, changing nothing; `--yes` takes the plan; `--dry-run` shows it,
 *   Grok Build's warning included, and changes nothing; a failed install writes no file;
 * - `--refresh` brings Nextly's entries up to date after their form changed, reports what
 *   changed, keeps a rule added by hand, and the second time has nothing to change.
 *
 * What separates a correct command from a plausible broken one: a write before the question, a
 * file written though the install failed, a rule or server of the person's dropped, a write that
 * follows a link out of the project, a plan without the allowlist warning, and a refresh that
 * adds tools or forgets to update an entry.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CORE_OPERATIONS } from "../../../operations/core";
import { assembleOperationList } from "../../../operations/list";
import { CURSOR_ALLOWLIST_NOTES } from "../../agents-setup/cursor-permissions";
import { RULES_STATEMENT } from "../../agents-setup/lines";
import type { PackageStep } from "../../agents-setup/plan";
import {
  askAtTerminal,
  outcomeLines,
  runAgentsSetup,
  type AgentsSetupDeps,
  type AgentsSetupOptions,
} from "../agents-setup";

vi.mock("@clack/prompts", () => ({
  confirm: vi.fn(async () => true),
  isCancel: () => false,
}));

const VERSION = "0.0.2-alpha.95";
const INSTALL = `pnpm add -D --save-exact @nextlyhq/plugin-mcp@${VERSION}`;

let home: string;
let outside: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-agents-home-"));
  outside = mkdtempSync(join(tmpdir(), "nextly-agents-outside-"));
  project = join(home, "app");
  mkdirSync(join(project, "node_modules", "nextly"), { recursive: true });
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ name: "app", dependencies: { nextly: VERSION } })
  );
  writeFileSync(
    join(project, "node_modules", "nextly", "package.json"),
    JSON.stringify({ name: "nextly", version: VERSION })
  );
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

/** The coding tools' folders, as a project they are used in holds them. */
function useTools(...folders: string[]): void {
  for (const folder of folders) mkdirSync(join(project, folder));
}

/** Every path under `folder`, with `/` between its parts, for a before-and-after comparison. */
function tree(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map(path => path.split(sep).join("/"))
    .sort();
}

/** A stand-in outside world, recording what it was asked. */
function deps(overrides: Partial<AgentsSetupDeps> = {}) {
  const seen = {
    shown: [] as string[],
    asked: [] as string[],
    installs: [] as PackageStep[],
  };
  const world: AgentsSetupDeps = {
    projectRoot: project,
    runningAgent: null,
    canAsk: true,
    ask: async question => {
      seen.asked.push(question);
      return true;
    },
    show: lines => {
      seen.shown.push(...lines);
    },
    operations: async () =>
      (await assembleOperationList({ core: CORE_OPERATIONS, plugins: [] }))
        .operations,
    packageStep: version => ({
      name: "@nextlyhq/plugin-mcp",
      version,
      state: "missing",
      install: INSTALL,
    }),
    install: async step => {
      seen.installs.push(step);
      // As the package manager records it: exactly that version, under the development
      // dependencies.
      const manifest = JSON.parse(
        readFileSync(join(project, "package.json"), "utf8")
      ) as Record<string, unknown>;
      writeFileSync(
        join(project, "package.json"),
        JSON.stringify({
          ...manifest,
          devDependencies: { [step.name]: step.version },
        })
      );
      return { code: 0 };
    },
    ...overrides,
  };
  return { world, seen };
}

/** A run of the command with `options`, as text unless `mode` says JSON. */
function setup(
  options: AgentsSetupOptions,
  world: AgentsSetupDeps,
  mode: "text" | "json" = "text"
) {
  return runAgentsSetup(options, mode, world);
}

/** The project's `file`, parsed as JSON. */
function json(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(project, file), "utf8")) as Record<
    string,
    unknown
  >;
}

describe("nextly agents setup", () => {
  it("shows one question listing every file, entry and rule for each tool found, then the package", async () => {
    useTools(".claude", ".cursor", ".codex");
    const { world, seen } = deps();

    await setup({}, world);

    expect(seen.asked).toEqual(["Set up these coding tools?"]);
    expect(seen.shown.join("\n")).toMatchSnapshot();
    expect(seen.shown).toContain(RULES_STATEMENT);
    expect(seen.shown).toContain(`      ! ${CURSOR_ALLOWLIST_NOTES[0] ?? ""}`);
    expect(seen.shown).toContain(
      `  @nextlyhq/plugin-mcp ${VERSION}: add as a development dependency (${INSTALL}).`
    );
  });

  it("asks with yes pre-selected", async () => {
    const clack = await import("@clack/prompts");
    await askAtTerminal("Set up these coding tools?");
    expect(clack.confirm).toHaveBeenCalledWith({
      message: "Set up these coding tools?",
      initialValue: true,
    });
  });

  it("adds the package first, then writes each tool's files, and nothing outside the project", async () => {
    useTools(".claude", ".cursor", ".codex");
    const homeBefore = tree(home).filter(path => !path.startsWith("app"));
    const outsideBefore = tree(outside);
    const order: string[] = [];
    const { world, seen } = deps();
    const install = world.install;
    const ran = await setup(
      {},
      {
        ...world,
        install: async step => {
          // No tool's file exists yet when the package manager runs.
          order.push(
            existsSync(join(project, ".mcp.json")) ? "after" : "before"
          );
          return install(step);
        },
      }
    );

    expect(ran.exitCode).toBe(0);
    expect(order).toEqual(["before"]);
    expect(seen.installs.map(step => step.version)).toEqual([VERSION]);
    expect(json("package.json").devDependencies).toEqual({
      "@nextlyhq/plugin-mcp": VERSION,
    });
    const entry = {
      type: "stdio",
      command: "npx",
      args: ["--no", "nextly", "mcp"],
    };
    expect(json(".mcp.json")).toEqual({ mcpServers: { nextly: entry } });
    expect(json(".cursor/mcp.json")).toEqual({ mcpServers: { nextly: entry } });
    expect(
      readFileSync(join(project, ".codex", "config.toml"), "utf8")
    ).toContain(
      '[mcp_servers.nextly]\ncommand = "npx"\nargs = ["--no", "nextly", "mcp"]'
    );
    expect(json(".claude/settings.json")).toMatchObject({
      permissions: {
        allow: expect.arrayContaining(["Bash(npx nextly jobs list *)"]),
        ask: expect.arrayContaining([
          "Bash(npx nextly jobs cancel *--site*)",
          "mcp__nextly__cancel_jobs",
        ]),
      },
    });
    expect(json(".cursor/permissions.json")).toMatchObject({
      terminalAllowlist: expect.arrayContaining(["npx nextly jobs list"]),
    });
    expect(
      readFileSync(join(project, ".codex", "rules", "nextly.rules"), "utf8")
    ).toContain('decision = "prompt"');
    // Nothing beside the project changed: the home folder around it, and a folder elsewhere.
    expect(tree(home).filter(path => !path.startsWith("app"))).toEqual(
      homeBefore
    );
    expect(tree(outside)).toEqual(outsideBefore);
    expect(outcomeLines(ran)).toContain(
      `Added @nextlyhq/plugin-mcp ${VERSION} as a development dependency.`
    );
  });

  it("never writes through a link, which may lead outside the project", async () => {
    // A junction on Windows, which needs no privilege and reads as a link all the same.
    symlinkSync(
      outside,
      join(project, ".claude"),
      process.platform === "win32" ? "junction" : "dir"
    );
    const { world } = deps();

    const ran = await setup({ tools: "claude-code" }, world);

    expect(readdirSync(outside)).toEqual([]);
    expect(ran.result?.leftAlone).toEqual([
      {
        file: ".claude/settings.json",
        why: ".claude is a link, which may lead outside the project",
      },
    ]);
    // The tool's other file, in the project itself, is written.
    expect(existsSync(join(project, ".mcp.json"))).toBe(true);
  });

  it("writes and adds nothing for --tools none", async () => {
    useTools(".claude");
    const { world, seen } = deps();

    const ran = await setup({ tools: "none" }, world);

    expect(ran.exitCode).toBe(0);
    expect(seen.asked).toEqual([]);
    expect(seen.installs).toEqual([]);
    expect(tree(project)).toEqual([
      ".claude",
      "node_modules",
      "node_modules/nextly",
      "node_modules/nextly/package.json",
      "package.json",
    ]);
  });

  it("refuses with nobody to ask and no --yes, after the plan, changing nothing", async () => {
    useTools(".claude", ".cursor");
    const before = tree(project);
    const { world, seen } = deps({ canAsk: false });

    await expect(setup({}, world)).rejects.toMatchObject({
      code: "AGENTS_SETUP_NEEDS_APPROVAL",
    });
    expect(seen.shown.length).toBeGreaterThan(0);
    await expect(setup({}, world, "json")).rejects.toMatchObject({
      code: "AGENTS_SETUP_NEEDS_APPROVAL",
    });
    expect(seen.installs).toEqual([]);
    expect(tree(project)).toEqual(before);

    // With --yes the plan shown is taken, Grok Build's list among it.
    const ran = await setup({ yes: true }, world);
    expect(ran.exitCode).toBe(0);
    expect(json(".cursor/permissions.json")).toHaveProperty(
      "terminalAllowlist"
    );
  });

  it("shows the plan with --dry-run, Grok Build's warning in text and JSON, and changes nothing", async () => {
    useTools(".cursor");
    const before = tree(project);
    const { world, seen } = deps();

    const ran = await setup({ dryRun: true }, world);
    const asJson = await setup({ dryRun: true }, deps().world, "json");

    expect(tree(project)).toEqual(before);
    expect(seen.installs).toEqual([]);
    expect(seen.asked).toEqual([]);
    expect(seen.shown).toContain(`      ! ${CURSOR_ALLOWLIST_NOTES[0] ?? ""}`);
    expect(outcomeLines(ran).at(-1)).toBe("Dry run: nothing was changed.");
    const permissions = asJson.result?.tools[0]?.files.find(
      file => file.file === ".cursor/permissions.json"
    );
    expect(permissions?.notes).toContain(CURSOR_ALLOWLIST_NOTES[0]);
    expect(permissions?.status).toBe("create");
  });

  it("writes no file when the install fails", async () => {
    useTools(".claude");
    const { world } = deps({ install: async () => ({ code: 1 }) });

    await expect(setup({ yes: true }, world)).rejects.toMatchObject({
      code: "AGENTS_INSTALL_FAILED",
    });
    expect(existsSync(join(project, ".mcp.json"))).toBe(false);
    expect(existsSync(join(project, ".claude", "settings.json"))).toBe(false);
  });

  it("writes nothing when the question is answered no", async () => {
    useTools(".claude");
    const before = tree(project);
    const { world, seen } = deps({ ask: async () => false });

    const ran = await setup({}, world);

    expect(ran.declined).toBe(true);
    expect(seen.installs).toEqual([]);
    expect(tree(project)).toEqual(before);
    expect(outcomeLines(ran)).toEqual(["Nothing was changed."]);
  });

  it("refuses a tool it doesn't set up, and a folder without nextly", async () => {
    const { world } = deps();
    await expect(
      setup({ tools: "claude-code,windsurf" }, world)
    ).rejects.toMatchObject({
      code: "AGENTS_TOOL_UNKNOWN",
    });
    rmSync(join(project, "node_modules"), { recursive: true });
    await expect(setup({ tools: "claude-code" }, world)).rejects.toMatchObject({
      code: "AGENTS_NOT_A_PROJECT",
    });
  });

  it("brings Nextly's entries up to date with --refresh, keeping a rule added by hand", async () => {
    useTools(".claude");
    const { world } = deps();
    await setup({ yes: true }, world);
    // An entry in an earlier form, and a rule of the person's own.
    writeFileSync(
      join(project, ".mcp.json"),
      JSON.stringify({
        mcpServers: { nextly: { command: "npx", args: ["nextly", "mcp"] } },
      })
    );
    const settings = json(".claude/settings.json") as {
      permissions: { allow: string[] };
    };
    settings.permissions.allow.unshift("Bash(git status)");
    writeFileSync(
      join(project, ".claude", "settings.json"),
      JSON.stringify(settings)
    );
    const installs: PackageStep[] = [];
    const refresh = deps({
      install: async step => {
        installs.push(step);
        return { code: 0 };
      },
    });

    const ran = await setup({ refresh: true, yes: true }, refresh.world);

    expect(installs).toEqual([]);
    expect(json(".mcp.json")).toEqual({
      mcpServers: {
        nextly: {
          command: "npx",
          args: ["--no", "nextly", "mcp"],
          type: "stdio",
        },
      },
    });
    expect(
      (json(".claude/settings.json") as typeof settings).permissions.allow[0]
    ).toBe("Bash(git status)");
    expect(ran.result?.tools[0]?.files[0]?.changes).toEqual([
      {
        action: "update",
        what: 'the "nextly" server: npx nextly mcp → npx --no nextly mcp',
      },
    ]);
    // The second time, nothing is left to change.
    const again = await setup({ refresh: true, yes: true }, deps().world);
    expect(outcomeLines(again)).toEqual([
      "Nothing to change: Nextly's entries are up to date.",
    ]);
  });

  it("adds no tool on --refresh where nothing was set up", async () => {
    useTools(".claude");
    const { world, seen } = deps();
    const ran = await setup({ refresh: true, yes: true }, world);
    expect(seen.installs).toEqual([]);
    expect(existsSync(join(project, ".mcp.json"))).toBe(false);
    expect(outcomeLines(ran)[0]).toMatch(/nothing to bring up to date/);
  });
});
