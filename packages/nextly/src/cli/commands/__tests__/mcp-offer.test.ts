/**
 * `nextly mcp` for a person at a terminal without the package, and what keeps standard output
 * for protocol messages.
 *
 * - the offer, answered yes: the project's package manager is run with exactly core's version, as
 *   a development dependency recorded exactly, then the command stops (exit 0), says to restart
 *   the coding tool and loads nothing; a failed install is its own refusal;
 * - answered no: nothing is installed, and the line names the install, exit 1;
 * - with nobody to ask: not asked, nothing installed;
 * - the install is `nextly add`'s, for each package manager a project can be installed with;
 * - while standard output is claimed, any other write to it goes to standard error, the protocol
 *   stream alone reaches standard output, and releasing it puts it back (`console.log` through it
 *   is seen in a real process, by `mcp.test.ts`).
 *
 * What separates a correct offer from a plausible broken one: an install of a range or `latest`,
 * an install without the yes, a run that goes on to serve after installing, and a claim that lets
 * a log line through.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getCoreVersion } from "../../../plugins/core-version";
import { claimStandardOutput, runMcp, type McpDeps } from "../mcp";
import type { McpInstall } from "../mcp-package";
import { mcpInstallFor, offerInstall } from "../mcp-package";

const state = vi.hoisted(() => ({ home: "" }));

// The configuration is the test's own; the real loader imports a compiled file Vitest can't serve.
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: {},
    appConfig: {},
    pluginConsent: undefined,
    projectRoot: state.home,
    configPath: null,
    dependencies: [],
  }),
}));

vi.mock("@nextlyhq/telemetry", () => ({
  detectAgent: () => ({ run_by: "person" }),
}));

beforeEach(() => {
  state.home = mkdtempSync(join(tmpdir(), "nextly-mcp-offer-"));
  writeFileSync(join(state.home, "package.json"), "{}\n");
  writeFileSync(join(state.home, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(state.home, { recursive: true, force: true });
});

const VERSION = getCoreVersion();

/** `nextly mcp`'s command as the program parses it, run in the test's project. */
async function mcpCommand(): Promise<Command> {
  let parsed: Command | undefined;
  const program = new Command()
    .option("-c, --config <path>")
    .option("--cwd <path>")
    .option("--verbose");
  program
    .command("mcp")
    .option("--site <name>")
    .action((_options, command: Command) => {
      parsed = command;
    });
  await program.parseAsync(["node", "nextly", "mcp", "--cwd", state.home]);
  if (parsed === undefined) throw new Error("not parsed");
  return parsed;
}

/** A run's outside world: an offer answered `answer`, recording each install and line. */
function depsFor(answer: boolean | null, code = 0) {
  const installs: McpInstall[] = [];
  const lines: string[] = [];
  const loaded: string[] = [];
  const asked: string[] = [];
  const deps: McpDeps = {
    offer: {
      canAsk: () => answer !== null,
      ask: question => {
        asked.push(question);
        return Promise.resolve(answer === true);
      },
      install: install => {
        installs.push(install);
        return Promise.resolve({ code });
      },
      write: line => lines.push(line),
    },
    loadStdio: entry => {
      loaded.push(entry);
      return Promise.reject(new Error("not loaded in this test"));
    },
    local: { operationList: () => Promise.reject(new Error("not reached")) },
    input: process.stdin,
    write: line => lines.push(line),
  };
  return { deps, installs, lines, loaded, asked };
}

describe("the offer at a terminal", () => {
  it("installs exactly core's version on yes, says to restart, and stops", async () => {
    vi.stubEnv("NEXTLY_AI", "");
    const run = depsFor(true);
    const code = await runMcp(await mcpCommand(), run.deps);
    expect(code).toBe(0);
    expect(run.asked).toEqual([
      `@nextlyhq/plugin-mcp is not installed in this project. Install it now with \`pnpm add -D --save-exact @nextlyhq/plugin-mcp@${VERSION}\`?`,
    ]);
    expect(run.installs).toEqual([
      {
        manager: "pnpm",
        args: ["add", "-D", "--save-exact", `@nextlyhq/plugin-mcp@${VERSION}`],
        root: state.home,
        text: `pnpm add -D --save-exact @nextlyhq/plugin-mcp@${VERSION}`,
      },
    ]);
    expect(run.lines).toEqual([
      "Installed @nextlyhq/plugin-mcp. Restart your coding tool so it starts `nextly mcp` again.",
    ]);
    expect(run.loaded).toEqual([]);
  });

  it("installs nothing on no, and names the install", async () => {
    vi.stubEnv("NEXTLY_AI", "");
    const run = depsFor(false);
    const code = await runMcp(await mcpCommand(), run.deps);
    expect(code).toBe(1);
    expect(run.installs).toEqual([]);
    expect(run.lines).toEqual([
      expect.stringMatching(
        /^✗ nextly mcp · @nextlyhq\/plugin-mcp is not installed.*\(MCP_PACKAGE_MISSING\)$/
      ),
    ]);
    expect(run.loaded).toEqual([]);
  });

  it("names a failed install as its own refusal", async () => {
    vi.stubEnv("NEXTLY_AI", "");
    const run = depsFor(true, 7);
    const code = await runMcp(await mcpCommand(), run.deps);
    expect(code).toBe(1);
    expect(run.installs).toHaveLength(1);
    expect(run.lines).toEqual([
      expect.stringMatching(/ended with exit code 7.*\(MCP_INSTALL_FAILED\)$/),
    ]);
  });

  it("asks nothing and installs nothing with nobody to ask", async () => {
    const run = depsFor(null);
    const ended = await offerInstall(
      { kind: "missing" },
      mcpInstallFor(state.home, VERSION),
      run.deps.offer
    );
    expect(ended.kind).toBe("refused");
    expect(run.asked).toEqual([]);
    expect(run.installs).toEqual([]);
  });
});

describe("the install it offers", () => {
  it.each([
    ["pnpm-lock.yaml", "pnpm add -D --save-exact"],
    ["package-lock.json", "npm install -D --save-exact"],
    ["yarn.lock", "yarn add -D --exact"],
    ["bun.lock", "bun add -D --exact"],
  ])("with %s, is `%s` at core's exact version", (lockfile, command) => {
    const folder = join(state.home, "app");
    mkdirSync(folder);
    writeFileSync(join(folder, "package.json"), "{}\n");
    writeFileSync(join(folder, lockfile), "");
    expect(mcpInstallFor(folder, VERSION).text).toBe(
      `${command} @nextlyhq/plugin-mcp@${VERSION}`
    );
  });
});

describe("where the install runs", () => {
  it("is the project's own folder, inside a workspace whose lockfile is above it", () => {
    // A workspace: one lockfile at its root, and the app a member of it with its own manifest.
    const app = join(state.home, "apps", "site");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "package.json"), "{}\n");
    const install = mcpInstallFor(app, VERSION);
    // The workspace's manager, from the lockfile above, run in the app, as `nextly add` runs it,
    // so the dependency goes in the app's manifest rather than the workspace root's.
    expect(install.manager).toBe("pnpm");
    expect(install.root).toBe(app);
  });
});

describe("standard output, claimed for protocol messages", () => {
  it("sends every other write to standard error, until it is released", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const outWrite = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown, ...rest: unknown[]) => {
        out.push(String(chunk));
        const done = rest.find(each => typeof each === "function");
        if (typeof done === "function") (done as () => void)();
        return true;
      });
    vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
      err.push(String(chunk));
      return true;
    });
    try {
      const claimed = claimStandardOutput();
      process.stdout.write("a stray write\n");
      await new Promise<void>(resolve =>
        claimed.protocol.write('{"jsonrpc":"2.0"}\n', () => resolve())
      );
      claimed.release();
      expect(out).toEqual(['{"jsonrpc":"2.0"}\n']);
      expect(err.join("")).toContain("a stray write");
      // Released, standard output is its own again.
      expect(process.stdout.write).toBe(outWrite);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
