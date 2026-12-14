/**
 * The check that keeps AI and MCP libraries out of core's dependency tree:
 * it must find one planted directly or deep in the tree and name the path,
 * pass the repository as it is, and fail rather than pass over a tree it
 * cannot read.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CORE_IMPORTERS,
  checkInstalled,
  checkLockfile,
  describeFinding,
  findInstalledAILibraries,
  isAILibrary,
  readLockfile,
  ROOT_IMPORTER,
  WALKED_IMPORTERS,
  walkCoreTree,
} from "./check-core-ai-libraries.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const realLockfile = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");

/**
 * A small lockfile in pnpm's shape: a toolchain document first, then the
 * project's, with the workspace root, a workspace link, a peer-suffixed key,
 * a quoted scoped name and an alias.
 */
const FIXTURE = `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.5.1
        version: 12.5.1

packages:

  pnpm@12.5.1:
    resolution: {integrity: sha512-x}

snapshots:

  pnpm@12.5.1: {}

---
lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      turbo:
        specifier: ^2.0.0
        version: 2.0.0

  packages/nextly:
    dependencies:
      '@nextlyhq/adapter':
        specifier: workspace:*
        version: link:../adapter
      wrapper:
        specifier: ^1.0.0
        version: 1.0.0(peer@2.0.0)
    optionalDependencies:
      native:
        specifier: ^1.0.0
        version: 1.0.0
    devDependencies:
      vitest:
        specifier: ^5.0.0
        version: 5.0.0

  packages/adapter:
    dependencies:
      'helper':
        specifier: ^3.0.0
        version: 3.0.0
    devDependencies:
      bundler:
        specifier: ^1.0.0
        version: 1.0.0

  packages/admin: {}

  packages/plugin-sdk: {}

  packages/plugin-mcp:
    dependencies:
      '@modelcontextprotocol/server':
        specifier: ^2.4.0
        version: 2.4.0

packages:

  wrapper@1.0.0:
    resolution: {integrity: sha512-a}

snapshots:

  '@modelcontextprotocol/server@2.4.0': {}

  helper@3.0.0:
    dependencies:
      renamed: real-name@4.0.0

  bundler@1.0.0: {}

  langchain@1.0.0: {}

  native@1.0.0:
    dependencies:
      archiver: 7zip-bin@5.2.0

  7zip-bin@5.2.0: {}

  peer@2.0.0: {}

  real-name@4.0.0: {}

  vitest@5.0.0: {}

  wrapper@1.0.0(peer@2.0.0):
    dependencies:
      peer: 2.0.0
    optionalDependencies:
      tiny: 0.1.0

  tiny@0.1.0: {}

  turbo@2.0.0: {}
`;

/** `text` with `line` added under the first line that ends with `after`. */
function plant(text, after, line) {
  const at = text.indexOf(after);
  if (at === -1) throw new Error(`no ${after} to plant under`);
  const end = text.indexOf("\n", at + after.length - 1);
  return `${text.slice(0, end + 1)}${line}\n${text.slice(end + 1)}`;
}

const nextly = ["packages/nextly"];

describe("the AI library list", () => {
  it("names the libraries and the scopes, and nothing that only looks like them", () => {
    for (const name of [
      "ai",
      "@ai-sdk/openai",
      "@modelcontextprotocol/sdk",
      "openai",
      "@anthropic-ai/sdk",
      "@langchain/core",
      "langchain",
      "@aws-sdk/client-bedrock",
      "@aws-sdk/client-bedrock-runtime",
      "@aws-sdk/client-bedrock-agent",
      "@aws-sdk/client-bedrock-agent-runtime",
      "@azure/ai-inference",
      "@azure-rest/ai-inference",
      "@huggingface/transformers",
    ]) {
      expect(isAILibrary(name), name).toBe(true);
    }
    for (const name of [
      "aim",
      "zod",
      "@aws-sdk/client-s3",
      "@aws-sdk/client-bedrockish",
      "@huggingface/hub",
      "openapi-types",
      "air",
    ]) {
      expect(isAILibrary(name), name).toBe(false);
    }
  });
});

describe("the lockfile's resolved tree", () => {
  it("reads the project's document, not the toolchain's", () => {
    const lock = readLockfile(FIXTURE);
    expect([...lock.importers.keys()]).toEqual([
      ".",
      "packages/nextly",
      "packages/adapter",
      "packages/admin",
      "packages/plugin-sdk",
      "packages/plugin-mcp",
    ]);
    expect(
      lock.snapshots.get("wrapper@1.0.0(peer@2.0.0)")?.dependencies
    ).toEqual(
      new Map([
        ["peer", "2.0.0"],
        ["tiny", "0.1.0"],
      ])
    );
  });

  it("walks links, peer-suffixed keys, aliases and optional dependencies, and finds nothing in a clean tree", () => {
    const tree = walkCoreTree(readLockfile(FIXTURE), nextly);
    expect(tree.libraries).toEqual([]);
    expect(tree.unresolved).toEqual([]);
    // nextly, the adapter, wrapper, native, vitest, helper, bundler, peer,
    // 7zip-bin (through an alias whose name starts with a digit), tiny and
    // real-name.
    expect(tree.reached).toBe(11);
  });

  it("counts the development dependencies of every workspace package it reaches, since a build may bundle them", () => {
    // Into the linked adapter's development dependencies, which its build
    // could inline into what ships.
    const devPlanted = FIXTURE.replace(
      "    devDependencies:\n      bundler:",
      "    devDependencies:\n      langchain:\n        specifier: ^1.0.0\n        version: 1.0.0\n      bundler:"
    );
    expect(
      walkCoreTree(readLockfile(devPlanted), nextly).libraries.map(
        describeFinding
      )
    ).toEqual([
      "langchain: packages/nextly > packages/adapter > langchain@1.0.0",
    ]);
  });

  it("counts an importer's optional dependencies", () => {
    const planted = FIXTURE.replace(
      "  native@1.0.0:\n    dependencies:",
      "  native@1.0.0:\n    dependencies:\n      '@openai/agents': 0.1.0"
    ).replace(
      "  bundler@1.0.0: {}",
      "  bundler@1.0.0: {}\n\n  '@openai/agents@0.1.0': {}"
    );
    expect(
      walkCoreTree(readLockfile(planted), nextly).libraries.map(describeFinding)
    ).toEqual([
      "@openai/agents: packages/nextly > native@1.0.0 > @openai/agents@0.1.0",
    ]);
  });

  it("finds a library hidden behind an alias", () => {
    const planted = FIXTURE.replace(
      "      renamed: real-name@4.0.0",
      "      renamed: real-name@4.0.0\n      llm: openai@4.0.0"
    ).replace(
      "  bundler@1.0.0: {}",
      "  bundler@1.0.0: {}\n\n  openai@4.0.0: {}"
    );
    expect(
      walkCoreTree(readLockfile(planted), nextly).libraries.map(describeFinding)
    ).toEqual([
      "openai: packages/nextly > packages/adapter > helper@3.0.0 > openai@4.0.0",
    ]);
  });

  it("names the alias when only the alias is a library's name", () => {
    const planted = FIXTURE.replace(
      "      renamed: real-name@4.0.0",
      "      ai: real-name@4.0.0"
    );
    expect(
      walkCoreTree(readLockfile(planted), nextly).libraries.map(describeFinding)
    ).toEqual([
      "ai: packages/nextly > packages/adapter > helper@3.0.0 > real-name@4.0.0",
    ]);
  });

  it("names a linked workspace package by its own manifest, so a workspace alias is found", () => {
    // `"llm": "workspace:openai@*"`: the link's key is the alias.
    const planted = FIXTURE.replace(
      "      wrapper:\n        specifier: ^1.0.0",
      "      llm:\n        specifier: workspace:openai@*\n        version: link:../openai\n      wrapper:\n        specifier: ^1.0.0"
    ).replace(
      "  packages/admin: {}",
      "  packages/openai: {}\n\n  packages/admin: {}"
    );
    const nameOf = importer =>
      importer === "packages/openai" ? "openai" : undefined;
    expect(
      walkCoreTree(readLockfile(planted), nextly, { nameOf }).libraries.map(
        describeFinding
      )
    ).toEqual(["openai: packages/nextly > packages/openai"]);
  });

  it("reads a dependency written on one line, and fails closed on one whose version it cannot read", () => {
    const inline = FIXTURE.replace(
      "    devDependencies:\n      vitest:",
      "    devDependencies:\n      openai: {specifier: ^4.0.0, version: 4.0.0}\n      vitest:"
    ).replace(
      "  bundler@1.0.0: {}",
      "  bundler@1.0.0: {}\n\n  openai@4.0.0: {}"
    );
    expect(
      walkCoreTree(readLockfile(inline), nextly).libraries.map(describeFinding)
    ).toEqual(["openai: packages/nextly > openai@4.0.0"]);
    const unreadable = FIXTURE.replace(
      "    devDependencies:\n      vitest:",
      "    devDependencies:\n      mystery: {specifier: ^1.0.0}\n      vitest:"
    );
    expect(
      walkCoreTree(readLockfile(unreadable), nextly).unresolved.map(
        f => f.entry
      )
    ).toEqual(["mystery@"]);
  });

  it("finds a library a workspace package requires as a peer", () => {
    const peersOf = importer =>
      importer === "packages/adapter"
        ? [
            { name: "helper", optional: false },
            { name: "ai", optional: true },
          ]
        : [];
    expect(
      walkCoreTree(readLockfile(FIXTURE), nextly, { peersOf }).libraries.map(
        describeFinding
      )
    ).toEqual(["ai: packages/nextly > packages/adapter > ai (peer)"]);
  });

  it("walks a required peer through the version the package resolves, and fails closed once it resolves none", () => {
    // The adapter requires `helper` as a peer and resolves it itself, as a
    // workspace package does to build; what `helper` depends on ships to
    // anyone whose installer adds the peer.
    const peersOf = importer =>
      importer === "packages/adapter"
        ? [{ name: "helper", optional: false }]
        : [];
    const planted = FIXTURE.replace(
      "      renamed: real-name@4.0.0",
      "      renamed: real-name@4.0.0\n      openai: 4.0.0"
    ).replace(
      "  bundler@1.0.0: {}",
      "  bundler@1.0.0: {}\n\n  openai@4.0.0: {}"
    );
    const resolved = walkCoreTree(readLockfile(planted), nextly, { peersOf });
    expect(resolved.libraries.map(describeFinding)).toEqual([
      "openai: packages/nextly > packages/adapter > helper@3.0.0 > openai@4.0.0",
    ]);
    expect(resolved.unresolved).toEqual([]);
    // The same peer, resolved nowhere in the adapter: its tree cannot be read.
    const unresolvedPeer = planted.replace(
      "    dependencies:\n      'helper':\n        specifier: ^3.0.0\n        version: 3.0.0\n",
      ""
    );
    expect(unresolvedPeer).not.toBe(planted);
    expect(
      walkCoreTree(readLockfile(unresolvedPeer), nextly, { peersOf }).unresolved
    ).toEqual([
      {
        entry: "helper (required peer)",
        path: ["packages/nextly", "packages/adapter", "helper (peer)"],
      },
    ]);
  });

  it("fails closed on a required peer the package does not resolve, and passes an optional one", () => {
    const peersOf = importer =>
      importer === "packages/adapter"
        ? [
            { name: "vendor-plugin", optional: false },
            { name: "maybe-later", optional: true },
          ]
        : [];
    expect(
      walkCoreTree(readLockfile(FIXTURE), nextly, { peersOf }).unresolved
    ).toEqual([
      {
        entry: "vendor-plugin (required peer)",
        path: ["packages/nextly", "packages/adapter", "vendor-plugin (peer)"],
      },
    ]);
  });

  it("walks the workspace root's packages, which every core package resolves from", () => {
    const planted = FIXTURE.replace(
      "    devDependencies:\n      turbo:",
      "    devDependencies:\n      openai:\n        specifier: ^4.0.0\n        version: 4.0.0\n      turbo:"
    ).replace(
      "  bundler@1.0.0: {}",
      "  bundler@1.0.0: {}\n\n  openai@4.0.0: {}"
    );
    expect(WALKED_IMPORTERS).toEqual([...CORE_IMPORTERS, ROOT_IMPORTER]);
    expect(
      walkCoreTree(readLockfile(planted)).libraries.map(describeFinding)
    ).toEqual(["openai: the workspace root > openai@4.0.0"]);
    // The control: the same plant is outside core's own trees.
    expect(
      walkCoreTree(readLockfile(planted), CORE_IMPORTERS).libraries
    ).toEqual([]);
  });

  it("names a library planted deep in the tree, with the path through a link and an alias", () => {
    const planted = FIXTURE.replace(
      "  real-name@4.0.0: {}",
      "  real-name@4.0.0:\n    dependencies:\n      '@ai-sdk/openai': 1.2.3\n\n  '@ai-sdk/openai@1.2.3': {}"
    );
    expect(
      walkCoreTree(readLockfile(planted), nextly).libraries.map(describeFinding)
    ).toEqual([
      "@ai-sdk/openai: packages/nextly > packages/adapter > helper@3.0.0 > real-name@4.0.0 > @ai-sdk/openai@1.2.3",
    ]);
  });

  it("finds the MCP library in an opt-in package, which may hold it", () => {
    expect(
      walkCoreTree(readLockfile(FIXTURE), [
        "packages/plugin-mcp",
      ]).libraries.map(f => f.library)
    ).toEqual(["@modelcontextprotocol/server"]);
  });

  it("reports what the tree points at but the lockfile does not hold", () => {
    const broken = FIXTURE.replace("  tiny@0.1.0: {}\n", "");
    expect(walkCoreTree(readLockfile(broken), nextly).unresolved).toEqual([
      {
        entry: "tiny@0.1.0",
        path: ["packages/nextly", "wrapper@1.0.0(peer@2.0.0)", "tiny@0.1.0"],
      },
    ]);
  });
});

describe("this repository's lockfile", () => {
  const lock = readLockfile(realLockfile);

  it("holds no AI or MCP library in core's tree, and the walk reaches it all", () => {
    const tree = walkCoreTree(lock);
    expect(tree.libraries).toEqual([]);
    expect(tree.unresolved).toEqual([]);
    // Core's packages reach hundreds of packages; a walk that stopped at the
    // first level would reach a few dozen.
    expect(tree.reached).toBeGreaterThan(300);
  });

  it("finds the MCP SDK the MCP plugin holds, so the walk would see one in core", () => {
    expect(
      walkCoreTree(lock, ["packages/plugin-mcp"]).libraries.length
    ).toBeGreaterThan(0);
  });

  it("walks all three of core's packages", () => {
    expect(CORE_IMPORTERS).toEqual([
      "packages/nextly",
      "packages/admin",
      "packages/plugin-sdk",
    ]);
    for (const core of ["packages/admin", "packages/plugin-sdk"]) {
      const planted = plant(
        realLockfile,
        `  ${core}:\n    dependencies:`,
        "      '@ai-sdk/openai':\n        specifier: ^1.0.0\n        version: 1.0.0"
      ).replace(
        "\nsnapshots:\n",
        "\nsnapshots:\n\n  '@ai-sdk/openai@1.0.0': {}\n"
      );
      expect(
        walkCoreTree(readLockfile(planted)).libraries.map(describeFinding)
      ).toContain(`@ai-sdk/openai: ${core} > @ai-sdk/openai@1.0.0`);
    }
  });

  it("names a library planted in the workspace root's development dependencies", () => {
    const rootAt = realLockfile.indexOf("\n  .:\n    dependencies:");
    const devAt = realLockfile.indexOf("\n    devDependencies:\n", rootAt);
    const at = devAt + "\n    devDependencies:\n".length;
    const planted =
      `${realLockfile.slice(0, at)}      openai:\n        specifier: ^4.0.0\n        version: 4.0.0\n${realLockfile.slice(at)}`.replace(
        "\nsnapshots:\n",
        "\nsnapshots:\n\n  openai@4.0.0: {}\n"
      );
    // Planted where the test says: the root's development dependencies.
    expect(
      readLockfile(planted)
        .importers.get(".")
        ?.groups.get("devDependencies")
        ?.get("openai")
    ).toBe("4.0.0");
    expect(
      walkCoreTree(readLockfile(planted)).libraries.map(describeFinding)
    ).toEqual(["openai: the workspace root > openai@4.0.0"]);
  });

  it("names a library planted as a direct dependency of nextly", () => {
    const planted = plant(
      realLockfile,
      "  packages/nextly:\n    dependencies:",
      "      ai:\n        specifier: ^5.0.0\n        version: 5.0.0"
    ).replace("\nsnapshots:\n", "\nsnapshots:\n\n  ai@5.0.0: {}\n");
    expect(
      walkCoreTree(readLockfile(planted)).libraries.map(describeFinding)
    ).toEqual(["ai: packages/nextly > ai@5.0.0"]);
  });

  it("names a library planted under something nextly depends on, with the path", () => {
    // A package nextly depends on that depends on nothing itself, so the
    // plant is the only thing under it.
    const nextlyDeps = lock.importers
      .get("packages/nextly")
      ?.groups.get("dependencies");
    const key = [...(nextlyDeps ?? [])]
      .filter(([, version]) => !version.startsWith("link:"))
      .map(([name, version]) => `${name}@${version}`)
      .find(k => lock.snapshots.get(k)?.dependencies.size === 0);
    if (key === undefined)
      throw new Error("no leaf dependency of nextly to plant under");
    const quoted =
      /^[a-z0-9]/.test(key) && !key.includes("(") ? key : `'${key}'`;
    const header = `\n  ${quoted}: {}\n`;
    expect(realLockfile.includes(header)).toBe(true);
    const planted = realLockfile
      .replace(
        header,
        `\n  ${quoted}:\n    dependencies:\n      openai: 4.0.0\n`
      )
      .replace("\nsnapshots:\n", "\nsnapshots:\n\n  openai@4.0.0: {}\n");
    expect(
      walkCoreTree(readLockfile(planted)).libraries.map(describeFinding)
    ).toContain(`openai: packages/nextly > ${key} > openai@4.0.0`);
  });

  it("passes as a command on this repository", () => {
    const out = execFileSync(
      process.execPath,
      [join(root, "scripts/check-core-ai-libraries.mjs")],
      { encoding: "utf8", cwd: root }
    );
    expect(out).toMatch(/none among the \d+ packages/);
  });
});

describe("installed modules", () => {
  const made = [];
  afterEach(() => {
    for (const dir of made.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  function project(dirs) {
    const dir = mkdtempSync(join(tmpdir(), "core-ai-libraries-"));
    made.push(dir);
    for (const each of dirs)
      mkdirSync(join(dir, "node_modules", each), { recursive: true });
    return join(dir, "node_modules");
  }

  it("finds a library installed at the top, nested, scoped or in pnpm's store", () => {
    const modules = project([
      "zod",
      "openai",
      "nextly/node_modules/ai",
      "@ai-sdk/openai",
      ".pnpm/x@1.0.0/node_modules/@modelcontextprotocol/sdk",
    ]);
    expect(
      findInstalledAILibraries(modules)
        .map(f => f.library)
        .sort()
    ).toEqual(["@ai-sdk/openai", "@modelcontextprotocol/sdk", "ai", "openai"]);
  });

  it("finds a library installed under another name, by its manifest", () => {
    const modules = project(["llm"]);
    writeFileSync(
      join(modules, "llm", "package.json"),
      JSON.stringify({ name: "openai" })
    );
    expect(findInstalledAILibraries(modules).map(f => f.library)).toEqual([
      "openai",
    ]);
  });

  it("finds none in a project without them", () => {
    expect(
      findInstalledAILibraries(project(["zod", "nextly/node_modules/react"]))
    ).toEqual([]);
  });
});

describe("the two checks, as the command runs them", () => {
  const made = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of made.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  function quiet() {
    const errors = [];
    vi.spyOn(console, "error").mockImplementation(
      line => void errors.push(String(line))
    );
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    return errors;
  }

  function lockfileWith(text) {
    const dir = mkdtempSync(join(tmpdir(), "core-ai-lockfile-"));
    made.push(dir);
    const file = join(dir, "pnpm-lock.yaml");
    writeFileSync(file, text);
    return file;
  }

  it("fails on a lockfile with a planted library, naming it and its path", () => {
    const errors = quiet();
    const planted = FIXTURE.replace(
      "  real-name@4.0.0: {}",
      "  real-name@4.0.0:\n    dependencies:\n      openai: 4.0.0\n\n  openai@4.0.0: {}"
    );
    expect(checkLockfile(lockfileWith(planted))).toBe(1);
    expect(errors.join("\n")).toContain(
      "openai: packages/nextly > packages/adapter > helper@3.0.0 > real-name@4.0.0 > openai@4.0.0"
    );
  });

  it("fails on a tree it cannot read, rather than passing over it", () => {
    const errors = quiet();
    expect(
      checkLockfile(lockfileWith(FIXTURE.replace("  tiny@0.1.0: {}\n", "")))
    ).toBe(1);
    expect(errors.join("\n")).toContain("tiny@0.1.0");
  });

  it("runs when invoked through a symbolic link, rather than exiting 0 unchecked", () => {
    const dir = mkdtempSync(join(tmpdir(), "core-ai-link-"));
    made.push(dir);
    const link = join(dir, "check.mjs");
    symlinkSync(join(root, "scripts/check-core-ai-libraries.mjs"), link);
    let status = 0;
    let stderr = "";
    try {
      execFileSync(
        process.execPath,
        [link, "--lockfile", join(dir, "no-such-lockfile.yaml")],
        { encoding: "utf8", stdio: "pipe" }
      );
    } catch (error) {
      status = error.status;
      stderr = String(error.stderr);
    }
    expect(status).toBe(1);
    expect(stderr).toContain("no lockfile at");
  });

  it("names the libraries it found as well as what it could not read", () => {
    const errors = quiet();
    const both = FIXTURE.replace(
      "  real-name@4.0.0: {}",
      "  real-name@4.0.0:\n    dependencies:\n      openai: 4.0.0\n\n  openai@4.0.0: {}"
    ).replace("  tiny@0.1.0: {}\n", "");
    expect(checkLockfile(lockfileWith(both))).toBe(1);
    const said = errors.join("\n");
    expect(said).toContain("openai: packages/nextly > packages/adapter");
    expect(said).toContain("tiny@0.1.0");
  });

  it("fails when there is nothing to read", () => {
    quiet();
    expect(checkLockfile(join(tmpdir(), "no-such-lockfile.yaml"))).toBe(1);
    expect(checkLockfile(undefined)).toBe(1);
    expect(checkInstalled(join(tmpdir(), "no-such-node-modules"))).toBe(1);
    expect(checkInstalled(undefined)).toBe(1);
  });

  it("passes a clean lockfile and clean installed modules, and fails installed ones holding a library", () => {
    const errors = quiet();
    expect(checkLockfile(lockfileWith(FIXTURE))).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), "core-ai-installed-"));
    made.push(dir);
    mkdirSync(join(dir, "node_modules", "zod"), { recursive: true });
    expect(checkInstalled(join(dir, "node_modules"))).toBe(0);
    mkdirSync(join(dir, "node_modules", "@ai-sdk", "openai"), {
      recursive: true,
    });
    expect(checkInstalled(join(dir, "node_modules"))).toBe(1);
    expect(errors.join("\n")).toContain("@ai-sdk/openai");
  });
});
