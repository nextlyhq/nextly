/**
 * A new project made inside a workspace: the one rule that finds the
 * workspace, the manager it is installed with, the edit that adds it to the
 * workspace's list (one entry, every other byte kept), and the choice to
 * join, asked where someone can be and never made unasked. Against real
 * directories, and through whole scaffolds with fake package managers.
 */
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  settleWorkspace,
  workspaceManagerRefusal,
} from "../create-nextly/join-workspace";
import { planEnvironment } from "../plan/from-flags";
import { newProjectPackageManager, workspaceManager } from "../utils/detect";
import {
  addToWorkspace,
  findEnclosingWorkspace,
  turboNote,
  withJsonWorkspace,
  withYamlPackage,
  workspaceJoinMessage,
} from "../utils/workspace";

import { ui } from "./clack-recorder";
import {
  git,
  HERMETIC,
  installFakeManagers,
  runCli,
  USER_AGENTS,
  captureConsole,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);

let repo: string;

beforeEach(async () => {
  // Its real path, as a process started in it reports its folder (macOS's
  // temporary folder is a link into /private).
  repo = await realpath(await mkdtemp(join(tmpdir(), "nextly-join-")));
  // The repository's root bounds every walk, as in a real checkout.
  await mkdir(join(repo, ".git"));
  ui.reset();
  // Launched by npm unless a test says otherwise: where a folder names no
  // manager, the launcher's decides what counts as its workspace, and the
  // command running these tests must not.
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.npm);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(repo, { recursive: true, force: true });
});

async function file(relative: string, content: string): Promise<void> {
  const at = join(repo, relative);
  await mkdir(join(at, ".."), { recursive: true });
  await writeFile(at, content);
}

const read = (relative: string) => readFile(join(repo, relative), "utf-8");

/** `edited` minus the one line holding `entry`: what must equal the file before the edit. */
const withoutLine = (edited: string, entry: string) =>
  edited
    .split("\n")
    .filter(line => !line.includes(JSON.stringify(entry)))
    .join("\n");

describe("the workspace a new project sits inside", () => {
  it("is the nearest one above it inside the repository, listed or not", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const found = await findEnclosingWorkspace(join(repo, "apps/site"));
    expect(found).toEqual({
      dir: repo,
      file: "pnpm-workspace.yaml",
      listed: false,
    });
    const listed = await findEnclosingWorkspace(join(repo, "packages/site"));
    expect(listed?.listed).toBe(true);
  });

  it("is never one above the repository that holds it", async () => {
    const outer = await mkdtemp(join(tmpdir(), "nextly-outer-"));
    try {
      await writeFile(
        join(outer, "pnpm-workspace.yaml"),
        "packages:\n  - '**'\n"
      );
      await mkdir(join(outer, "repo/.git"), { recursive: true });
      expect(
        await findEnclosingWorkspace(join(outer, "repo/apps/site"))
      ).toBeUndefined();
    } finally {
      await rm(outer, { recursive: true, force: true });
    }
  });

  it("is none where nothing above declares one", async () => {
    expect(
      await findEnclosingWorkspace(join(repo, "apps/site"))
    ).toBeUndefined();
  });

  // npm, Bun and Yarn read members from package.json alone, so a
  // pnpm-workspace.yaml beside their project (this CLI's build allowlist, or
  // a list nobody installs from) makes no workspace a project could join.
  it.each([
    ["npm", "package-lock.json", '{"private":true}'],
    ["Bun", "bun.lock", '{"private":true}'],
    ["Yarn", "yarn.lock", '{"private":true}'],
    [
      "npm, named by its packageManager field",
      undefined,
      '{"packageManager":"npm@11.4.2"}',
    ],
  ])(
    "is none for a project on %s whose only workspace file is pnpm's",
    async (_manager, lockfile, pkg) => {
      await file("package.json", pkg);
      if (lockfile) await file(lockfile, "");
      await file(
        "pnpm-workspace.yaml",
        "packages:\n  - apps/*\nallowBuilds:\n  esbuild: true\n"
      );
      expect(
        await findEnclosingWorkspace(join(repo, "apps/site"))
      ).toBeUndefined();
    }
  );

  it("is a package.json with workspaces, in the array and the object form", async () => {
    await file(
      "package.json",
      '{"private":true,"workspaces":{"packages":["apps/*"]}}'
    );
    expect(await findEnclosingWorkspace(join(repo, "apps/site"))).toEqual({
      dir: repo,
      file: "package.json",
      listed: true,
    });
  });
});

// Each manager reads one declaration: pnpm a pnpm-workspace.yaml `packages`
// list, npm, Bun and Yarn package.json `workspaces`. The manager is the one
// the folder names; else pnpm for a `packages` list; else the run's own
// (--package-manager, else the launcher). A declaration that manager never
// reads is no workspace, so a project is never listed where its install
// does not look.
describe("the workspace a project sits inside, by manager and declaration", () => {
  const declarations = {
    "a pnpm-workspace.yaml packages list": { yaml: "packages:\n  - apps/*\n" },
    "a pnpm-workspace.yaml with no packages": {
      yaml: "allowBuilds:\n  esbuild: true\n",
    },
    "package.json workspaces": { workspaces: ["apps/*"] },
    "both files": { yaml: "packages:\n  - apps/*\n", workspaces: ["apps/*"] },
  } as const;
  type Declaration = keyof typeof declarations;
  type Found = "pnpm-workspace.yaml" | "package.json" | "none";
  interface Setup {
    lockfile?: string;
    pin?: string;
    agent: string;
    flag?: "pnpm";
  }
  const [Y, J, N] = ["pnpm-workspace.yaml", "package.json", "none"] as const;
  // Found for each declaration, in the order above.
  const setups: Array<[string, Setup, readonly [Found, Found, Found, Found]]> =
    [
      [
        "pnpm, by its lockfile",
        { lockfile: "pnpm-lock.yaml", agent: USER_AGENTS.npm },
        [Y, N, N, Y],
      ],
      [
        "pnpm, by its packageManager field",
        { pin: "pnpm@10.28.1", agent: USER_AGENTS.npm },
        [Y, N, N, Y],
      ],
      [
        "npm, by its lockfile",
        { lockfile: "package-lock.json", agent: USER_AGENTS.pnpm },
        [N, N, J, J],
      ],
      [
        "Bun, by its lockfile",
        { lockfile: "bun.lock", agent: USER_AGENTS.pnpm },
        [N, N, J, J],
      ],
      [
        "Yarn, by its lockfile",
        { lockfile: "yarn.lock", agent: USER_AGENTS.pnpm },
        [N, N, J, J],
      ],
      [
        "nothing named, launched by pnpm",
        { agent: USER_AGENTS.pnpm },
        [Y, N, N, Y],
      ],
      [
        "nothing named, launched by npm",
        { agent: USER_AGENTS.npm },
        [Y, N, J, Y],
      ],
      [
        "nothing named, --package-manager pnpm under npm",
        { agent: USER_AGENTS.npm, flag: "pnpm" },
        [Y, N, N, Y],
      ],
    ];
  const rows = setups.flatMap(([setup, how, found]) =>
    (Object.keys(declarations) as Declaration[]).map(
      (declaration, at) => [setup, declaration, found[at], how] as const
    )
  );

  it.each(rows)("%s, with %s: %s", async (_setup, declaration, found, how) => {
    vi.stubEnv("npm_config_user_agent", how.agent);
    const declared: { yaml?: string; workspaces?: readonly string[] } =
      declarations[declaration];
    if (declared.yaml) await file("pnpm-workspace.yaml", declared.yaml);
    await file(
      "package.json",
      JSON.stringify({
        private: true,
        ...(how.pin ? { packageManager: how.pin } : {}),
        ...(declared.workspaces ? { workspaces: declared.workspaces } : {}),
      })
    );
    if (how.lockfile) await file(how.lockfile, "");
    const workspace = await findEnclosingWorkspace(
      join(repo, "apps/site"),
      how.flag
    );
    expect(workspace?.file ?? "none").toBe(found);
  });
});

describe("the manager a project inside a workspace is installed with", () => {
  it("is pnpm for a pnpm workspace, whatever started the generator", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    for (const agent of [USER_AGENTS.npm, USER_AGENTS.pnpm]) {
      vi.stubEnv("npm_config_user_agent", agent);
      const workspace = await findEnclosingWorkspace(join(repo, "apps/site"));
      expect(await workspaceManager(workspace!)).toBe("pnpm");
    }
  });

  it("is the root lockfile's, then its packageManager field's", async () => {
    await file(
      "package.json",
      '{"private":true,"packageManager":"bun@1.2.0","workspaces":["apps/*"]}'
    );
    const workspace = (await findEnclosingWorkspace(join(repo, "apps/site")))!;
    expect(await workspaceManager(workspace)).toBe("bun");
    await file("package-lock.json", "{}");
    expect(await workspaceManager(workspace)).toBe("npm");
  });

  it("is the one the plan reports, whatever started the generator, emptied folder or not", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    vi.stubEnv("npm_config_user_agent", USER_AGENTS.npm);
    const target = join(repo, "tools/site");
    expect((await planEnvironment(target)).detectedPackageManager).toBe("pnpm");
    expect(await newProjectPackageManager(target, { emptied: true })).toBe(
      "pnpm"
    );
    expect(await newProjectPackageManager(target, { emptied: false })).toBe(
      "pnpm"
    );
  });

  it("refuses another one named on the command line, with the command that works", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    const workspace = await findEnclosingWorkspace(join(repo, "apps/site"));
    const refusal = workspaceManagerRefusal(workspace, "pnpm", "npm");
    expect(refusal).toContain("inside a pnpm workspace");
    expect(refusal).toContain("--package-manager pnpm");
    expect(workspaceManagerRefusal(workspace, "pnpm", "pnpm")).toBeUndefined();
    expect(
      workspaceManagerRefusal(workspace, "pnpm", undefined)
    ).toBeUndefined();
  });
});

describe("adding a project to the workspace's list", () => {
  it("adds one line to a block list, after its last item, keeping every other byte", () => {
    const before =
      "# The workspace\npackages:\n  # apps\n  - 'apps/*' # the sites\n\n  - packages/*\n\nallowBuilds:\n  esbuild: true\n";
    const after = withYamlPackage(before, "tools/site");
    expect(after).toContain('  - packages/*\n  - "tools/site"\n');
    expect(withoutLine(after, "tools/site")).toBe(before);
  });

  it("adds to a flow list, and makes a list where there is none", () => {
    expect(withYamlPackage("packages: [apps/*]\nfoo: 1\n", "x/y")).toBe(
      'packages: [apps/*, "x/y"]\nfoo: 1\n'
    );
    expect(withYamlPackage("packages: []\n", "x/y")).toBe(
      'packages: ["x/y"]\n'
    );
    expect(withYamlPackage("allowBuilds:\n  esbuild: true", "x/y")).toBe(
      'allowBuilds:\n  esbuild: true\npackages:\n  - "x/y"\n'
    );
  });

  it("adds to an unindented block list, a multi-line flow list, and a flow list ending in a comma", () => {
    expect(withYamlPackage("packages:\n- apps/*\nfoo: 1\n", "x")).toBe(
      'packages:\n- apps/*\n- "x"\nfoo: 1\n'
    );
    expect(withYamlPackage("packages: [\n  apps/*,\n  pkgs/*\n]\n", "x")).toBe(
      'packages: [\n  apps/*,\n  pkgs/*,\n  "x"\n]\n'
    );
    expect(withYamlPackage("packages: [\n  apps/*,\n]\n", "x")).toBe(
      'packages: [\n  apps/*,\n  "x"\n]\n'
    );
    expect(withYamlPackage("packages: [a, b,]\n", "x")).toBe(
      'packages: [a, b, "x"]\n'
    );
    expect(withYamlPackage('packages: ["a]b", c]\n', "x")).toBe(
      'packages: ["a]b", c, "x"]\n'
    );
  });

  it("finds a quoted packages key, in a block and a flow list", () => {
    expect(withYamlPackage('"packages":\n  - apps/*\n', "x")).toBe(
      '"packages":\n  - apps/*\n  - "x"\n'
    );
    expect(withYamlPackage("'packages': [apps/*]\n", "x")).toBe(
      "'packages': [apps/*, \"x\"]\n"
    );
  });

  it("keeps a file's CRLF line ends", () => {
    expect(withYamlPackage("packages:\r\n  - apps/*\r\n", "x")).toBe(
      'packages:\r\n  - apps/*\r\n  - "x"\r\n'
    );
  });

  it("adds to package.json's workspaces, in its own layout, keeping every other byte", () => {
    const multi =
      '{\n  "name": "root",\n  "workspaces": [\n    "apps/*",\n    "packages/*"\n  ],\n  "private": true\n}\n';
    const added = withJsonWorkspace(multi, "tools/site");
    expect(added).toContain('    "packages/*",\n    "tools/site"\n  ]');
    expect(
      withoutLine(added, "tools/site").replace('"packages/*",', '"packages/*"')
    ).toBe(multi);
    expect(withJsonWorkspace('{"workspaces":["apps/*"]}', "x")).toBe(
      '{"workspaces":["apps/*", "x"]}'
    );
    expect(withJsonWorkspace('{"workspaces":[]}', "x")).toBe(
      '{"workspaces":["x"]}'
    );
    expect(
      withJsonWorkspace(
        '{"workspaces":{"packages":["a"],"nohoist":["b"]}}',
        "x"
      )
    ).toBe('{"workspaces":{"packages":["a", "x"],"nohoist":["b"]}}');
  });

  it("edits the last workspaces key, the one JSON.parse reads, where the file has two", () => {
    expect(
      withJsonWorkspace(
        '{"workspaces":["old/*"],"name":"r","workspaces":["new/*"]}',
        "x"
      )
    ).toBe('{"workspaces":["old/*"],"name":"r","workspaces":["new/*", "x"]}');
  });

  it("reads a key named workspaces inside a string or a nested object as no list", () => {
    const text =
      '{"description":"\\"workspaces\\": [nope]","config":{"workspaces":["no"]},"workspaces":["apps/*"]}';
    expect(withJsonWorkspace(text, "x")).toBe(
      '{"description":"\\"workspaces\\": [nope]","config":{"workspaces":["no"]},"workspaces":["apps/*", "x"]}'
    );
  });

  it("takes no other object's packages list for a workspaces object without one", () => {
    expect(() =>
      withJsonWorkspace(
        '{"workspaces":{"nohoist":["a"]},"config":{"packages":["b"]}}',
        "x"
      )
    ).toThrow("no `workspaces` list");
  });

  it("refuses to write an edit that would change anything but the one entry, and leaves the file as it was", async () => {
    // `packages` is an alias of a list written elsewhere in the file: it
    // reads as a list, but no edit at `packages` can add one entry and leave
    // the rest as it reads.
    const yaml = "shared: &apps\n  - apps/*\npackages: *apps\n";
    await file("pnpm-workspace.yaml", yaml);
    const workspace = (await findEnclosingWorkspace(join(repo, "tools/site")))!;
    expect(workspace.file).toBe("pnpm-workspace.yaml");
    await expect(
      addToWorkspace(join(repo, "tools/site"), workspace)
    ).rejects.toThrow("pnpm-workspace.yaml could not be edited");
    expect(await read("pnpm-workspace.yaml")).toBe(yaml);
  });

  it("refuses to add a folder a ! pattern would still leave out, naming the pattern", async () => {
    await file(
      "pnpm-workspace.yaml",
      "packages:\n  - apps/*\n  - '!tools/**'\n"
    );
    const workspace = (await findEnclosingWorkspace(join(repo, "tools/site")))!;
    await expect(
      addToWorkspace(join(repo, "tools/site"), workspace)
    ).rejects.toThrow("!tools/**");
    expect(await read("pnpm-workspace.yaml")).toBe(
      "packages:\n  - apps/*\n  - '!tools/**'\n"
    );
  });

  it("escapes glob characters in the folder's path, so the entry names that folder alone", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const target = join(repo, "apps/[group]/site");
    const workspace = (await findEnclosingWorkspace(target))!;
    await addToWorkspace(target, workspace);
    expect(await read("pnpm-workspace.yaml")).toContain(
      '  - "apps/\\\\[group\\\\]/site"'
    );
    expect((await findEnclosingWorkspace(target))?.listed).toBe(true);
    // A folder the escaped entry would also match is still left out.
    expect(
      (await findEnclosingWorkspace(join(repo, "apps/g/site")))?.listed
    ).toBe(false);
  });

  it("edits the list the workspace's manager reads where a folder declares two", async () => {
    // An npm workspace that also holds the build allowlist this CLI writes.
    await file("package.json", '{"private":true,"workspaces":["packages/*"]}');
    await file("package-lock.json", "{}");
    await file(
      "pnpm-workspace.yaml",
      "packages: []\nallowBuilds:\n  esbuild: true\n"
    );
    const workspace = (await findEnclosingWorkspace(
      join(repo, "packages/lib")
    ))!;
    expect(workspace).toEqual({
      dir: repo,
      file: "package.json",
      listed: true,
    });
    const other = (await findEnclosingWorkspace(join(repo, "tools/site")))!;
    expect(other.file).toBe("package.json");
    await addToWorkspace(join(repo, "tools/site"), other);
    expect(JSON.parse(await read("package.json")).workspaces).toEqual([
      "packages/*",
      "tools/site",
    ]);
    expect(await read("pnpm-workspace.yaml")).toBe(
      "packages: []\nallowBuilds:\n  esbuild: true\n"
    );
  });

  it("changes nothing for a project the list already names, by a glob or a path", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    const workspace = (await findEnclosingWorkspace(join(repo, "apps/site")))!;
    expect(await addToWorkspace(join(repo, "apps/site"), workspace)).toBe(
      false
    );
    expect(await read("pnpm-workspace.yaml")).toBe("packages:\n  - apps/*\n");
  });
});

describe("the choice to join", () => {
  const settle = async (
    manager: "pnpm" | "npm" | "bun" | "yarn",
    choice: { join?: boolean; canAsk?: boolean }
  ) => {
    const workspace = (await findEnclosingWorkspace(join(repo, "tools/site")))!;
    return settleWorkspace({
      targetDir: join(repo, "tools/site"),
      workspace,
      manager,
      join: choice.join ?? false,
      canAsk: choice.canAsk ?? false,
    });
  };

  beforeEach(async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
  });

  it("is asked, yes by default, and on yes adds the exact path", async () => {
    ui.answers.confirm = true;
    expect(await settle("pnpm", { canAsk: true })).toEqual({
      joined: true,
      root: repo,
    });
    expect(ui.asked).toHaveLength(1);
    expect(await read("pnpm-workspace.yaml")).toBe(
      'packages:\n  - apps/*\n  - "tools/site"\n'
    );
  });

  it("on no, changes nothing and prints how to join", async () => {
    ui.answers.confirm = false;
    expect(await settle("pnpm", { canAsk: true })).toEqual({ joined: false });
    expect(await read("pnpm-workspace.yaml")).toBe("packages:\n  - apps/*\n");
    expect(ui.out.join("\n")).toContain('add "tools/site" to `packages`');
  });

  it("with no one to ask, changes nothing and prints how to join", async () => {
    expect(await settle("pnpm", {})).toEqual({ joined: false });
    expect(ui.asked).toEqual([]);
    expect(await read("pnpm-workspace.yaml")).toBe("packages:\n  - apps/*\n");
    expect(ui.out.join("\n")).toContain("allowBuilds");
  });

  it("with --join-workspace, joins unasked, with or without someone to ask", async () => {
    expect(await settle("pnpm", { join: true })).toEqual({
      joined: true,
      root: repo,
    });
    expect(ui.asked).toEqual([]);
    expect(await read("pnpm-workspace.yaml")).toContain('  - "tools/site"');
  });

  it("stands apart, with the reason and the steps, when the folder can't be added", async () => {
    await file(
      "pnpm-workspace.yaml",
      "packages:\n  - apps/*\n  - '!tools/**'\n"
    );
    expect(await settle("pnpm", { join: true })).toEqual({ joined: false });
    const said = ui.out.join("\n");
    expect(said).toContain("!tools/**");
    expect(said).toContain('add "tools/site" to `packages`');
  });

  it("refuses to join a folder that keeps its own pnpm-workspace.yaml, which would make it a separate workspace", async () => {
    await file("tools/site/pnpm-workspace.yaml", "packages: []\n");
    expect(await settle("pnpm", { join: true })).toEqual({ joined: false });
    expect(await read("pnpm-workspace.yaml")).toBe("packages:\n  - apps/*\n");
    expect(ui.out.join("\n")).toContain(
      join("tools", "site", "pnpm-workspace.yaml")
    );
  });

  it("leaves a Yarn workspace as it is, and says joining one is not done yet", async () => {
    expect(await settle("yarn", { join: true })).toEqual({ joined: false });
    expect(await read("pnpm-workspace.yaml")).toBe("packages:\n  - apps/*\n");
    expect(ui.out.join("\n")).toContain(
      "Joining a Yarn workspace is not done for you yet"
    );
  });

  it("prints what a Turborepo pipeline needs, and leaves turbo.json as it is", async () => {
    const turbo = '{"tasks":{"build":{"outputs":[".next/**"]}}}';
    await file("turbo.json", turbo);
    await settle("pnpm", {});
    const said = ui.out.join("\n");
    expect(said).toContain("turbo.json was left as it is");
    expect(said).toContain('"cache": false');
    expect(await read("turbo.json")).toBe(turbo);
  });

  it("says nothing of Turborepo without a turbo.json", async () => {
    const workspace = (await findEnclosingWorkspace(join(repo, "tools/site")))!;
    expect(
      await turboNote(workspace, join(repo, "tools/site"))
    ).toBeUndefined();
  });
});

describe("a scaffold inside a workspace", () => {
  async function run(
    args: string[],
    agent: string
  ): Promise<{
    code: number;
    installs: { manager: string; args: string[]; cwd: string }[];
  }> {
    const work = join(repo, "apps");
    await mkdir(work, { recursive: true });
    captureConsole();
    const fakes = await installFakeManagers(join(repo, ".fakes"));
    vi.stubEnv("npm_config_user_agent", agent);
    const code = await runCli(
      [
        "site",
        "--yes",
        "--start",
        "blank",
        "--db",
        "sqlite",
        ...HERMETIC,
        ...args,
      ],
      { cwd: work }
    );
    const installs = (await fakes.calls()).filter(
      call => call.args[0] === "install"
    );
    return { code, installs };
  }

  /** A `yalc` on PATH that only records its calls: what it was asked, and where. */
  async function fakeYalc(): Promise<
    () => Promise<{ args: string[]; cwd: string }[]>
  > {
    const log = join(repo, ".fakes", "yalc.log");
    const bin = join(repo, ".fakes", "yalc-bin");
    await mkdir(bin, { recursive: true });
    await writeFile(log, "");
    await writeFile(
      join(bin, "yalc.mjs"),
      'import { appendFileSync } from "node:fs";\n' +
        `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");\n`
    );
    // As the fake managers are: a script for a Unix shell, and one Windows runs.
    await writeFile(
      join(bin, "yalc"),
      `#!/bin/sh\nexec "${process.execPath}" "\${0%/*}/yalc.mjs" "$@"\n`,
      { mode: 0o755 }
    );
    await writeFile(
      join(bin, "yalc.cmd"),
      `@"${process.execPath}" "%~dp0yalc.mjs" %*\r\n`
    );
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
    return async () =>
      (await readFile(log, "utf-8"))
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line) as { args: string[]; cwd: string });
  }

  async function committedRepository(): Promise<string> {
    await rm(join(repo, ".git"), { recursive: true, force: true });
    git(["init", "-q"], repo);
    git(
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "start",
      ],
      repo
    );
    return git(["log", "--format=%H"], repo);
  }

  it("joins a pnpm workspace with --join-workspace: its exact path listed, approvals in the root, installed from the root, no commit", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const history = await committedRepository();
    const { code, installs } = await run(["--join-workspace"], USER_AGENTS.npm);
    expect(code).toBe(0);
    const yaml = await read("pnpm-workspace.yaml");
    expect(yaml).toContain('  - "apps/site"');
    expect(yaml).toContain("better-sqlite3");
    // The scaffold's whole native-build set, its template's ESLint resolver
    // included: pnpm 11 refuses an install with a build left unapproved.
    expect(yaml).toContain("unrs-resolver");
    expect(installs).toEqual([
      expect.objectContaining({ manager: "pnpm", cwd: repo }),
    ]);
    // Recursive, so a root that sets `recursiveInstall: false` still
    // installs the member it just took in.
    expect(installs[0]?.args).toEqual(["install", "--recursive"]);
    expect(existsSync(join(repo, "apps/site/pnpm-workspace.yaml"))).toBe(false);
    expect(git(["log", "--format=%H"], repo)).toBe(history);
  });

  it.each([
    ["npm", "package-lock.json"],
    ["bun", "bun.lock"],
  ] as const)(
    "joins a %s workspace, installed from its root",
    async (manager, lockfile) => {
      await file(
        "package.json",
        '{\n  "private": true,\n  "workspaces": ["packages/*"]\n}\n'
      );
      await file(lockfile, "");
      const { code, installs } = await run(
        ["--join-workspace"],
        USER_AGENTS.pnpm
      );
      expect(code).toBe(0);
      expect(JSON.parse(await read("package.json")).workspaces).toEqual([
        "packages/*",
        "apps/site",
      ]);
      expect(installs).toEqual([
        expect.objectContaining({ manager, cwd: repo }),
      ]);
    }
  );

  it("stands alone under an npm project whose only workspace file is pnpm's, installed in its own folder", async () => {
    // npm installs members from package.json alone: an entry added to this
    // YAML would leave the new project with no dependencies installed.
    const yaml = "packages:\n  - packages/*\nallowBuilds:\n  esbuild: true\n";
    await file("package.json", '{"private":true}');
    await file("package-lock.json", "{}");
    await file("pnpm-workspace.yaml", yaml);
    const { code, installs } = await run(["--join-workspace"], USER_AGENTS.npm);
    expect(code).toBe(0);
    expect(await read("pnpm-workspace.yaml")).toBe(yaml);
    expect(await read("package.json")).toBe('{"private":true}');
    expect(installs).toEqual([
      expect.objectContaining({ manager: "npm", cwd: join(repo, "apps/site") }),
    ]);
  });

  it("stands alone under package.json workspaces when pnpm installs it, which never reads them, installed in its own folder", async () => {
    // Nothing in the parent names a manager, so pnpm, which launched the
    // run, installs the project: an entry in `workspaces` would leave it
    // with no dependencies installed.
    const pkg = '{"private":true,"workspaces":["packages/*"]}';
    await file("package.json", pkg);
    const { code, installs } = await run(
      ["--join-workspace"],
      USER_AGENTS.pnpm
    );
    expect(code).toBe(0);
    expect(await read("package.json")).toBe(pkg);
    expect(installs).toEqual([
      expect.objectContaining({
        manager: "pnpm",
        cwd: join(repo, "apps/site"),
      }),
    ]);
    // Its own workspace file, so pnpm takes it for a root of its own.
    expect(existsSync(join(repo, "apps/site/pnpm-workspace.yaml"))).toBe(true);
  });

  it("makes no repository in a project that joins a workspace outside any repository", async () => {
    // Outside a repository, a scaffold would otherwise make one in the new
    // folder, and every later lookup in it would stop at its `.git`.
    await rm(join(repo, ".git"), { recursive: true, force: true });
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const { code } = await run(["--join-workspace"], USER_AGENTS.pnpm);
    expect(code).toBe(0);
    expect(existsSync(join(repo, "apps/site/.git"))).toBe(false);
    expect(
      (await findEnclosingWorkspace(join(repo, "apps/site")))?.listed
    ).toBe(true);
  });

  it("with --yes and no --join-workspace, changes no root file and installs nothing", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const { code, installs } = await run([], USER_AGENTS.pnpm);
    expect(code).toBe(0);
    expect(await read("pnpm-workspace.yaml")).toBe(
      "packages:\n  - packages/*\n"
    );
    expect(installs).toEqual([]);
    expect(ui.out.join("\n")).toContain('add "apps/site" to `packages`');
  });

  it("installs a project a glob already lists from the root, changing nothing in the list", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    const { code, installs } = await run([], USER_AGENTS.pnpm);
    expect(code).toBe(0);
    expect(await read("pnpm-workspace.yaml")).not.toContain('"apps/site"');
    expect(installs).toEqual([
      expect.objectContaining({ manager: "pnpm", cwd: repo }),
    ]);
  });

  it("keeps yalc's local packages for a project that joins, installed from the root", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const yalc = await fakeYalc();
    const { code, installs } = await run(
      ["--join-workspace", "--use-yalc"],
      USER_AGENTS.pnpm
    );
    expect(code).toBe(0);
    const added = await yalc();
    expect(added.map(call => call.args.join(" "))).toContain("add nextly");
    expect(added.every(call => call.cwd === join(repo, "apps/site"))).toBe(
      true
    );
    // Installed from the root before the local packages are added, and again after.
    expect(installs).toEqual([
      expect.objectContaining({ manager: "pnpm", cwd: repo }),
      expect.objectContaining({ manager: "pnpm", cwd: repo }),
    ]);
  });

  it("refuses a dry run naming another manager than the workspace's, as the run would", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const { code } = await run(
      ["--package-manager", "npm", "--dry-run"],
      USER_AGENTS.npm
    );
    expect(code).toBe(2);
  });

  it("refuses --package-manager naming another manager than the workspace's, writing nothing", async () => {
    await file("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    const { code } = await run(
      ["--package-manager", "npm", "--join-workspace"],
      USER_AGENTS.npm
    );
    expect(code).toBe(2);
    expect(existsSync(join(repo, "apps/site"))).toBe(false);
    expect(await read("pnpm-workspace.yaml")).toBe(
      "packages:\n  - packages/*\n"
    );
  });
});

describe("the steps printed when the project stands apart", () => {
  it.each(["pnpm", "npm", "bun"] as const)(
    "name the folder, the list and the root to install from for %s",
    async manager => {
      await file("package.json", '{"workspaces":["packages/*"]}');
      const workspace = (await findEnclosingWorkspace(
        join(repo, "apps/site")
      ))!;
      const steps = workspaceJoinMessage(
        join(repo, "apps/site"),
        workspace,
        manager,
        ["better-sqlite3"]
      );
      expect(steps).toContain('add "apps/site" to `workspaces`');
      expect(steps).toContain(`run ${manager} install from ${repo}`);
    }
  );
});
