/**
 * `nextly agents setup` in a project on disk, its outside world (the terminal, the package
 * manager) stood in for, core's real operation list behind its rules.
 *
 * - with all three tools in use, the one question shows every
 *   file and every entry and rule, the package to add, Nextly's record, Grok Build's allowlist
 *   warning, what the rules are and are not, and the spelling they match; "yes" is pre-selected;
 * - answered yes: the package is added first, at the project's version of nextly, then each
 *   tool's MCP file runs `npx --no nextly@<version> mcp`, each rules file holds its rules, and the
 *   record names exactly what was written; nothing outside the project changes, and a file reached
 *   through a link is left alone;
 * - `--tools none` writes and adds nothing; nobody to ask without `--yes` refuses after the plan,
 *   changing nothing, and under `--json` the refusal comes with the plan; `--yes` takes the plan;
 *   `--dry-run` shows it, Grok Build's warning included, and changes nothing; a failed install
 *   writes no file;
 * - `--refresh` changes only what the record names: it brings Nextly's entries up to date, names
 *   each rule it adds or takes out, keeps the person's rules, updates the record, and the second
 *   time has nothing to change; in a file the record doesn't name it adds nothing, not even under
 *   `--yes`, and says how to take the file over; a `nextly` server the person wrote stays theirs;
 * - a file is replaced whole, never cut short where it stands.
 *
 * What separates a correct command from a plausible broken one: a write before the question, a
 * file written though the install failed, a rule or server of the person's changed or claimed, a
 * refresh that writes to a file Nextly never set up, a record that misses what was written, a
 * write that follows a link out of the project, and a plan without the allowlist warning.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../config";
import { CORE_OPERATIONS } from "../../../operations/core";
import { takenNouns } from "../../../operations/core/content/taken-nouns";
import {
  contentEntities,
  contentViews,
} from "../../../operations/core/content/views";
import type { OperationDefinition } from "../../../operations/definition";
import { assembleOperationList } from "../../../operations/list";
import { readOperation } from "../../../operations/__tests__/fixtures";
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
const ENTRY = {
  type: "stdio",
  command: "npx",
  args: ["--no", `nextly@${VERSION}`, "mcp"],
};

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
function deps(
  overrides: Partial<AgentsSetupDeps> = {},
  extra: readonly OperationDefinition[] = []
) {
  const seen = {
    shown: [] as string[],
    asked: [] as string[],
    installs: [] as PackageStep[],
    /** The configuration file each load of the operation list was given. */
    configs: [] as (string | undefined)[],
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
    operations: async config => {
      seen.configs.push(config);
      return (
        await assembleOperationList({
          core: [...CORE_OPERATIONS, ...extra],
          plugins: [],
        })
      ).operations;
    },
    views: () => Promise.resolve([]),
    handCommands: () => [],
    packageManager: "npm",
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

/** Nextly's record, as the project holds it. */
function record(): Record<string, Record<string, string[]>> {
  return json(".nextly-agents.json").files as Record<
    string,
    Record<string, string[]>
  >;
}

describe("nextly agents setup", () => {
  it("writes an ask rule for each command of the project's own that saves", async () => {
    useTools(".claude", ".codex");
    const configs: (string | undefined)[] = [];
    const views = contentViews(
      contentEntities({
        collections: [
          defineCollection({
            slug: "posts",
            fields: [text({ name: "title" })],
          }),
        ],
      }),
      CORE_OPERATIONS,
      takenNouns(CORE_OPERATIONS)
    );
    const { world } = deps({
      views: config => {
        configs.push(config);
        return Promise.resolve(views);
      },
    });
    await setup({}, world);

    const { ask, allow } = json(".claude/settings.json").permissions as Record<
      "ask" | "allow",
      string[]
    >;
    for (const words of ["posts create", "content posts update"]) {
      expect(
        ask.filter(rule => rule.includes(` ${words} `)),
        words
      ).not.toEqual([]);
    }
    expect(allow.join("\n")).not.toContain("posts");
    // From the same configuration as the operations.
    expect(configs).toEqual([undefined]);
  });

  it("shows one question listing every file, entry and rule for each tool found, the package and the record", async () => {
    useTools(".claude", ".cursor", ".codex");
    const { world, seen } = deps();

    await setup({}, world);

    expect(seen.asked).toEqual(["Set up these coding tools?"]);
    expect(seen.shown.join("\n")).toMatchSnapshot();
    expect(seen.shown).toContain(RULES_STATEMENT);
    expect(seen.shown).toContain(
      "They match Nextly's commands typed as `npx --no nextly <command>`."
    );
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

  it("adds the package first, then writes each tool's files and the record of them, and nothing outside the project", async () => {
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
    expect(json(".mcp.json")).toEqual({ mcpServers: { nextly: ENTRY } });
    expect(json(".cursor/mcp.json")).toEqual({ mcpServers: { nextly: ENTRY } });
    expect(
      readFileSync(join(project, ".codex", "config.toml"), "utf8")
    ).toContain(
      `[mcp_servers.nextly]\ncommand = "npx"\nargs = ["--no", "nextly@${VERSION}", "mcp"]`
    );
    const settings = json(".claude/settings.json") as {
      permissions: { allow: string[]; ask: string[] };
    };
    expect(settings.permissions.allow).toContain(
      "Bash(npx --no nextly plugins list *)"
    );
    expect(settings.permissions.ask).toContain("mcp__nextly__cancel_jobs");
    // The record names exactly what each file was given.
    expect(record()).toMatchObject({
      ".mcp.json": { mcpServers: ["nextly"] },
      ".cursor/mcp.json": { mcpServers: ["nextly"] },
      ".codex/config.toml": { mcp_servers: ["nextly"], tools: ["cancel_jobs"] },
      ".claude/settings.json": {
        "permissions.allow": settings.permissions.allow,
        "permissions.ask": settings.permissions.ask,
      },
    });
    expect(Object.keys(record()).sort()).toEqual([
      ".claude/settings.json",
      ".codex/config.toml",
      ".codex/rules/nextly.rules",
      ".cursor/mcp.json",
      ".cursor/permissions.json",
      ".mcp.json",
    ]);
    // Nothing beside the project changed, and no file was left half-written beside its own.
    expect(tree(home).filter(path => !path.startsWith("app"))).toEqual(
      homeBefore
    );
    expect(tree(outside)).toEqual(outsideBefore);
    expect(tree(project).filter(path => path.includes("nextly-tmp"))).toEqual(
      []
    );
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
    // The tool's other file, in the project itself, is written, and only it is recorded.
    expect(existsSync(join(project, ".mcp.json"))).toBe(true);
    expect(Object.keys(record())).toEqual([".mcp.json"]);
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

  it("refuses with nobody to ask and no --yes after the plan, the plan in its JSON, changing nothing", async () => {
    useTools(".claude", ".cursor");
    const before = tree(project);
    const { world, seen } = deps({ canAsk: false });

    const asText = await setup({}, world);
    expect(asText.exitCode).toBe(2);
    expect(asText.errors).toMatchObject([
      { code: "AGENTS_SETUP_NEEDS_APPROVAL" },
    ]);
    expect(seen.shown.length).toBeGreaterThan(0);
    // Under --json, the plan to approve comes with the refusal.
    const asJson = await setup({}, world, "json");
    expect(asJson.exitCode).toBe(2);
    expect(asJson.errors).toMatchObject([
      { code: "AGENTS_SETUP_NEEDS_APPROVAL" },
    ]);
    const permissions = asJson.result?.tools
      .find(tool => tool.id === "cursor")
      ?.files.find(file => file.file === ".cursor/permissions.json");
    expect(permissions?.changes).toContainEqual({
      action: "add",
      what: "allow npx --no nextly plugins list",
    });
    expect(permissions?.notes).toContain(CURSOR_ALLOWLIST_NOTES[0]);
    expect(seen.installs).toEqual([]);
    expect(tree(project)).toEqual(before);

    // With --yes the plan shown is taken, Grok Build's list among it.
    const ran = await setup({ yes: true }, world);
    expect(ran.exitCode).toBe(0);
    expect(json(".cursor/permissions.json")).toHaveProperty(
      "terminalAllowlist"
    );
  });

  it("names --config in the command its refusal says applies the plan, so the retry reads the same configuration", async () => {
    useTools(".claude");
    const config = "cms/nextly.config.ts";
    const refused = await setup(
      { json: true },
      deps({ canAsk: false, config }).world,
      "json"
    );
    expect(refused.errors).toMatchObject([
      {
        code: "AGENTS_SETUP_NEEDS_APPROVAL",
        next: "Read the plan, then run `nextly agents setup --config cms/nextly.config.ts --json --yes` to apply it.",
      },
    ]);
    // A refresh's refusal names it too.
    await setup({ yes: true, rules: false }, deps({ config }).world);
    const refresh = await setup(
      { refresh: true },
      deps({ canAsk: false, config: "other/nextly.config.ts" }).world
    );
    expect(refresh.errors).toMatchObject([
      {
        code: "AGENTS_SETUP_NEEDS_APPROVAL",
        next: "Read the plan, then run `nextly agents setup --refresh --config other/nextly.config.ts --yes` to apply it.",
      },
    ]);
  });

  it("quotes a --config a shell would expand, so the retry reads the file that was named", async () => {
    useTools(".claude");
    const refused = await setup(
      {},
      deps({ canAsk: false, config: "cms/$tenant's/`x`.config.ts" }).world
    );
    expect(refused.errors).toMatchObject([
      {
        next: "Read the plan, then run `nextly agents setup --config 'cms/$tenant'\\''s/`x`.config.ts' --yes` to apply it.",
      },
    ]);
  });

  it("names --cwd in the command its refusal says applies the plan, quoted for the shell, so the retry sets up the same project", async () => {
    useTools(".claude");
    const refused = await setup(
      { tools: "codex", json: true },
      deps({ canAsk: false, cwd: "apps/cms", config: "nextly.config.ts" })
        .world,
      "json"
    );
    expect(refused.errors).toMatchObject([
      {
        next: "Read the plan, then run `nextly agents setup --tools codex --cwd apps/cms --config nextly.config.ts --json --yes` to apply it.",
      },
    ]);
    // A refresh's refusal names it too, as one word where a shell would split or expand it.
    await setup({ yes: true, rules: false }, deps().world);
    const refresh = await setup(
      { refresh: true },
      deps({
        canAsk: false,
        cwd: "../my $sites/cms",
        config: "other/nextly.config.ts",
      }).world
    );
    expect(refresh.errors).toMatchObject([
      {
        next: "Read the plan, then run `nextly agents setup --refresh --cwd '../my $sites/cms' --config other/nextly.config.ts --yes` to apply it.",
      },
    ]);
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
    expect(existsSync(join(project, ".nextly-agents.json"))).toBe(false);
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
    ).rejects.toMatchObject({ code: "AGENTS_TOOL_UNKNOWN" });
    rmSync(join(project, "node_modules"), { recursive: true });
    await expect(setup({ tools: "claude-code" }, world)).rejects.toMatchObject({
      code: "AGENTS_NOT_A_PROJECT",
    });
  });

  it("brings its own entries up to date with --refresh, naming each rule, keeping the person's, and following the record", async () => {
    useTools(".claude");
    // Set up while a quiet read `posts list` was on the list.
    await setup(
      { yes: true },
      deps({}, [readOperation({ showsSiteData: false })]).world
    );
    expect(record()[".claude/settings.json"]?.["permissions.allow"]).toContain(
      "Bash(npx --no nextly posts list *)"
    );
    // Then: the server entry from an earlier release, and a rule of the person's own.
    writeFileSync(
      join(project, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          nextly: {
            command: "npx",
            args: ["--no", "nextly@0.0.2-alpha.94", "mcp"],
          },
        },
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
    const inodeBefore = statSync(join(project, ".claude", "settings.json")).ino;
    // The new release's list: `posts list` is gone, and `posts drafts` is new.
    const refresh = deps({}, [
      readOperation({
        id: "posts.drafts",
        command: ["posts", "drafts"],
        showsSiteData: false,
      }),
    ]);

    const ran = await setup({ refresh: true, yes: true }, refresh.world);

    expect(refresh.seen.installs).toEqual([]);
    expect(json(".mcp.json")).toEqual({ mcpServers: { nextly: ENTRY } });
    const after = json(".claude/settings.json") as typeof settings;
    expect(after.permissions.allow[0]).toBe("Bash(git status)");
    expect(after.permissions.allow).toContain(
      "Bash(npx --no nextly posts drafts *)"
    );
    expect(after.permissions.allow).not.toContain(
      "Bash(npx --no nextly posts list *)"
    );
    // Every rule taken out or added is named in what the refresh prints.
    expect(refresh.seen.shown).toContain(
      "      - allow Bash(npx --no nextly posts list *)"
    );
    expect(refresh.seen.shown).toContain(
      "      + allow Bash(npx --no nextly posts drafts *)"
    );
    expect(ran.result?.tools[0]?.files[0]?.changes).toEqual([
      {
        action: "update",
        what: `the "nextly" server: npx --no nextly@0.0.2-alpha.94 mcp → npx --no nextly@${VERSION} mcp`,
      },
    ]);
    // The record follows, and never names the person's rule.
    const allowed = record()[".claude/settings.json"]?.["permissions.allow"];
    expect(allowed).toContain("Bash(npx --no nextly posts drafts *)");
    expect(allowed).not.toContain("Bash(npx --no nextly posts list *)");
    expect(allowed).not.toContain("Bash(git status)");
    // The file was replaced whole, a new file put in its place.
    expect(statSync(join(project, ".claude", "settings.json")).ino).not.toBe(
      inodeBefore
    );
    // The second time, nothing is left to change.
    const again = await setup(
      { refresh: true, yes: true },
      deps({}, [
        readOperation({
          id: "posts.drafts",
          command: ["posts", "drafts"],
          showsSiteData: false,
        }),
      ]).world
    );
    expect(outcomeLines(again)).toEqual([
      "Nothing to change: Nextly's entries are up to date.",
    ]);
  });

  it.each([
    ["--refresh", { refresh: true, yes: true }],
    ["a second setup", { yes: true }],
  ] as const)(
    "takes its own rule for a command out on %s once the command shows what the site holds, and keeps one the person wrote",
    async (_how, flags) => {
      useTools(".claude");
      const list = "Bash(npx --no nextly posts list *)";
      await setup(
        { yes: true },
        deps({}, [readOperation({ showsSiteData: false })]).world
      );
      const settings = json(".claude/settings.json") as {
        permissions: { allow: string[] };
      };
      expect(settings.permissions.allow).toContain(list);
      // The person's own, for the same command in words of their own.
      settings.permissions.allow.push("Bash(npx --no nextly posts list)");
      writeFileSync(
        join(project, ".claude", "settings.json"),
        JSON.stringify(settings)
      );

      const later = deps({}, [readOperation()]);
      await setup(flags, later.world);

      const { allow } = (json(".claude/settings.json") as typeof settings)
        .permissions;
      expect(allow).not.toContain(list);
      expect(allow).toContain("Bash(npx --no nextly posts list)");
      expect(later.seen.shown).toContain(`      - allow ${list}`);
      expect(
        record()[".claude/settings.json"]?.["permissions.allow"]
      ).not.toContain(list);
    }
  );

  it("adds nothing on --refresh --yes to a file Nextly never set up, a hand rule or a hand server in it", async () => {
    useTools(".claude");
    mkdirSync(join(project, ".claude"), { recursive: true });
    const settings = {
      permissions: { allow: ["Bash(npx nextly migrate *)"] },
    };
    writeFileSync(
      join(project, ".claude", "settings.json"),
      JSON.stringify(settings)
    );
    const server = {
      mcpServers: { nextly: { command: "node", args: ["./my-server.js"] } },
    };
    writeFileSync(join(project, ".mcp.json"), JSON.stringify(server));
    const before = tree(project);
    const { world, seen } = deps();

    const ran = await setup({ refresh: true, yes: true }, world);

    expect(json(".claude/settings.json")).toEqual(settings);
    expect(json(".mcp.json")).toEqual(server);
    expect(tree(project)).toEqual(before);
    expect(seen.shown).toContain(
      "  .claude/settings.json: left alone: not set up by Nextly (it isn't on Nextly's record); run `nextly agents setup` to take it over."
    );
    expect(seen.shown).toContain(
      "  .mcp.json: left alone: not set up by Nextly (it isn't on Nextly's record); run `nextly agents setup` to take it over."
    );
    expect(ran.result?.skipped.map(file => file.file)).toEqual([
      ".mcp.json",
      ".claude/settings.json",
    ]);
  });

  it("names the spelling of Nextly's commands for the project's package manager", async () => {
    useTools(".claude");
    const { world, seen } = deps({ packageManager: "yarn" });
    const ran = await setup({ yes: true }, world);
    expect(seen.shown).toContain(
      "They match Nextly's commands typed as `yarn nextly <command>`."
    );
    expect(ran.result?.nextSteps).toContain(
      "Run Nextly's commands as `yarn nextly <command>`, the spelling the rules match."
    );
    const settings = json(".claude/settings.json") as {
      permissions: { allow: string[] };
    };
    expect(settings.permissions.allow).toContain(
      "Bash(yarn nextly plugins list *)"
    );
  });

  it("passes --config on in each entry from the project's root, keeps it on the record, and a refresh keeps it", async () => {
    useTools(".claude");
    // Given absolute, as a path from anywhere: the entry names it from the project's root.
    const first = deps({ config: join(project, "cms", "nextly.config.ts") });
    await setup({ yes: true, rules: false }, first.world);
    const withConfig = {
      ...ENTRY,
      args: [...ENTRY.args, "--config", "cms/nextly.config.ts"],
    };
    expect(first.seen.configs).toEqual(["cms/nextly.config.ts"]);
    expect(json(".mcp.json")).toEqual({ mcpServers: { nextly: withConfig } });
    expect(json(".nextly-agents.json").config).toBe("cms/nextly.config.ts");

    // A refresh given no --config reads the one on the record, and keeps it in the entry.
    const refresh = deps();
    await setup({ refresh: true, yes: true }, refresh.world);
    expect(refresh.seen.configs).toEqual(["cms/nextly.config.ts"]);
    expect(json(".mcp.json")).toEqual({ mcpServers: { nextly: withConfig } });
  });

  it("refuses a configuration file outside the project, from --config or the record, and changes nothing", async () => {
    useTools(".claude");
    const before = tree(project);
    // Named with --config: up past the project's folder, or absolute somewhere else.
    for (const config of [
      "../shared/nextly.config.ts",
      join(outside, "nextly.config.ts"),
    ]) {
      const refused = deps({ config });
      await expect(setup({ yes: true }, refused.world)).rejects.toMatchObject({
        code: "AGENTS_CONFIG_OUTSIDE_PROJECT",
        logContext: { from: "flag" },
      });
      // Refused before the configuration is read, or anything written.
      expect(refused.seen.configs).toEqual([]);
    }
    expect(tree(project)).toEqual(before);

    // Named by a committed record: a refresh refuses it too.
    await setup({ yes: true, rules: false }, deps().world);
    const record = json(".nextly-agents.json");
    writeFileSync(
      join(project, ".nextly-agents.json"),
      JSON.stringify({
        ...record,
        config: "cms/../../elsewhere/nextly.config.ts",
      })
    );
    const refresh = deps();
    await expect(
      setup({ refresh: true, yes: true }, refresh.world)
    ).rejects.toMatchObject({
      code: "AGENTS_CONFIG_OUTSIDE_PROJECT",
      logContext: { from: "record" },
    });
    expect(refresh.seen.configs).toEqual([]);

    // The control: a file inside the project, the same way up and back, is taken.
    const inside = deps({ config: "cms/../nextly.config.ts" });
    await setup({ yes: true, rules: false }, inside.world);
    expect(inside.seen.configs).toEqual(["nextly.config.ts"]);
  });

  it("says when the coding tools' server is set to another version than the project has, until a refresh", async () => {
    useTools(".claude");
    const set = await setup({ yes: true }, deps().world);
    // Just set up: the server starts the project's version, so nothing is said.
    expect(set.result?.drift).toBeNull();
    expect(outcomeLines(set).join("\n")).not.toContain("is set to");

    // The package moved without `nextly upgrade`.
    writeFileSync(
      join(project, "node_modules", "nextly", "package.json"),
      JSON.stringify({ name: "nextly", version: "0.0.2-alpha.96" })
    );
    const line = `Your coding tools' Nextly server is set to ${VERSION}, but this project has 0.0.2-alpha.96. Run \`npx --no nextly agents setup --refresh\`.`;
    const dry = await setup({ refresh: true, dryRun: true }, deps().world);
    expect(dry.result?.drift).toBe(line);
    expect(outcomeLines(dry).at(-1)).toBe(line);

    // The refresh brings the entry up, and with it the record: nothing more to say.
    const refreshed = await setup({ refresh: true, yes: true }, deps().world);
    expect(refreshed.result?.drift).toBeNull();
    expect(outcomeLines(refreshed).join("\n")).not.toContain("is set to");
    expect(json(".nextly-agents.json").pinned).toEqual({
      ".mcp.json": "0.0.2-alpha.96",
    });
  });

  it("says nothing of a server's version where Nextly set up no coding tool", async () => {
    useTools(".claude");
    const ran = await setup({ tools: "none" }, deps().world);
    expect(ran.result?.drift).toBeNull();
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
