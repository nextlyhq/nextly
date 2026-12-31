/**
 * Each coding tool's MCP file, as `nextly agents setup` writes it in a fresh project, starts the
 * project's own `nextly mcp`.
 *
 * A fresh project holds `nextly` (this repository's build, linked in as a package manager links
 * one) and a migrated SQLite database. The command runs as the installer's step runs it
 * (all three tools named with `--tools`, and `--yes`), with the package manager stood in for by a link to
 * this repository's `@nextlyhq/plugin-mcp` and the development dependency it records. Then, for
 * each tool, the command its file names is started in the project exactly as the file names it,
 * and spoken to over standard input and output as a coding tool would: `initialize`, then
 * `tools/list`. Every line on its standard output must be a protocol message.
 *
 * What separates a correct file from a plausible broken one: an entry that starts some other
 * `nextly` (a fetched one, or none), one that writes a line of its own on standard output, and a
 * package recorded at another version than the project's `nextly`.
 */
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import { CORE_OPERATIONS } from "../../../operations/core";
import { assembleOperationList } from "../../../operations/list";
import { getCoreVersion } from "../../../plugins/core-version";
import { createTestNextly } from "../../../plugins/test-nextly";
import {
  readTomlFile,
  keyLine,
  stringArrayValue,
  stringValue,
} from "../../agents/mcp-files/toml-tables";
import { runAgentsSetup } from "../agents-setup";
import { findMcpPackage, mcpInstallFor } from "../mcp-package";

/** This repository's packages folder. */
const PACKAGES = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../.."
);

const SECRET = "test-secret-must-be-at-least-32-characters-long!!";

let home: string;
let project: string;
let databaseUrl: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "nextly-agents-mcp-"));
  project = join(home, "app");
  mkdirSync(join(project, "node_modules", ".bin"), { recursive: true });
  mkdirSync(join(project, "node_modules", "@nextlyhq"), { recursive: true });
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({
      name: "app",
      private: true,
      dependencies: { nextly: getCoreVersion() },
    })
  );
  writeFileSync(
    join(project, "nextly.config.ts"),
    'import { defineConfig } from "nextly/config";\n\nexport default defineConfig({ collections: [] });\n'
  );
  // As a package manager links a workspace package, and its bin.
  symlinkSync(
    join(PACKAGES, "nextly"),
    join(project, "node_modules", "nextly"),
    "dir"
  );
  symlinkSync(
    join("..", "nextly", "dist", "cli", "nextly.mjs"),
    join(project, "node_modules", ".bin", "nextly")
  );
  databaseUrl = `file:${join(project, "site.db")}`;
  const adapter = await createAdapter({
    type: "sqlite",
    url: databaseUrl,
  } as Parameters<typeof createAdapter>[0]);
  const n = await createTestNextly({ collections: [], adapter });
  await n.destroy();
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Starts `command args` in `cwd` (the project), says `initialize` then `tools/list`, and answers both. */
async function speak(
  command: string,
  args: readonly string[],
  cwd: string = project
): Promise<{
  readonly messages: unknown[];
  readonly stdout: string;
  readonly stderr: string;
}> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DB_DIALECT: "sqlite",
    DATABASE_URL: databaseUrl,
    NEXTLY_SECRET: SECRET,
    NEXTLY_TELEMETRY_DISABLED: "1",
  };
  delete env.NEXTLY_AI;
  const child = spawn(command, [...args], { cwd, env, stdio: "pipe" });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", chunk => {
    stderr += String(chunk);
  });
  const messages: unknown[] = [];
  const answered = (id: number) =>
    new Promise<void>((done, failed) => {
      const timer = setTimeout(
        () => failed(new Error(`no answer to ${String(id)}: ${stderr}`)),
        45_000
      );
      child.stdout.on("data", chunk => {
        stdout += String(chunk);
        const lines = stdout.split("\n").filter(line => line.trim() !== "");
        messages.length = 0;
        for (const line of lines) messages.push(JSON.parse(line));
        if (messages.some(m => (m as { id?: unknown }).id === id)) {
          clearTimeout(timer);
          done();
        }
      });
    });
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify(message)}\n`);
  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "Fixture Tool", version: "1.0.0" },
      },
    });
    await answered(1);
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await answered(2);
  } finally {
    child.stdin.end();
    child.kill();
  }
  return { messages, stdout, stderr };
}

/** The command a JSON MCP file's `nextly` server runs. */
function jsonEntry(file: string): { command: string; args: string[] } {
  const parsed = JSON.parse(readFileSync(join(project, file), "utf8")) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  const entry = parsed.mcpServers.nextly;
  expect(entry).toBeDefined();
  return entry as { command: string; args: string[] };
}

/** The command a TOML config's `[mcp_servers.nextly]` runs. */
function tomlEntry(file: string): { command: string; args: string[] } {
  const read = readTomlFile(readFileSync(join(project, file), "utf8"));
  const table = read?.tables.find(
    t => t.path.join(".") === "mcp_servers.nextly"
  );
  expect(table).toBeDefined();
  const value = (key: string) =>
    table?.body.map(keyLine).find(line => line?.key === key)?.value ?? "";
  return {
    command: stringValue(value("command")) ?? "",
    args: stringArrayValue(value("args")) ?? [],
  };
}

describe("each coding tool's MCP file starts the project's own nextly mcp", () => {
  it("is written in a fresh project with the package at nextly's exact version", async () => {
    const installs: string[] = [];
    const ran = await runAgentsSetup(
      { tools: "claude-code,cursor,codex", yes: true },
      "json",
      {
        projectRoot: project,
        runningAgent: null,
        canAsk: false,
        ask: async () => false,
        show: () => {},
        operations: async () =>
          (await assembleOperationList({ core: CORE_OPERATIONS, plugins: [] }))
            .operations,
        views: () => Promise.resolve([]),
        handCommands: () => [],
        packageManager: "pnpm",
        packageStep: version => {
          const found = findMcpPackage(project, version);
          return {
            name: "@nextlyhq/plugin-mcp",
            version,
            state: found.kind === "found" ? "present" : "missing",
            install: mcpInstallFor(project, version).text,
          };
        },
        // The package manager's work: the package linked in, recorded at exactly that version.
        install: async step => {
          installs.push(`${step.name}@${step.version}`);
          symlinkSync(
            join(PACKAGES, "plugin-mcp"),
            join(project, "node_modules", "@nextlyhq", "plugin-mcp"),
            "dir"
          );
          const manifest = JSON.parse(
            readFileSync(join(project, "package.json"), "utf8")
          ) as object;
          writeFileSync(
            join(project, "package.json"),
            JSON.stringify({
              ...manifest,
              devDependencies: { [step.name]: step.version },
            })
          );
          return { code: 0 };
        },
      }
    );
    expect(ran.exitCode).toBe(0);
    expect(installs).toEqual([`@nextlyhq/plugin-mcp@${getCoreVersion()}`]);
    const manifest = JSON.parse(
      readFileSync(join(project, "package.json"), "utf8")
    ) as {
      devDependencies: Record<string, string>;
    };
    expect(manifest.devDependencies["@nextlyhq/plugin-mcp"]).toBe(
      getCoreVersion()
    );
    expect(findMcpPackage(project, getCoreVersion()).kind).toBe("found");
  });

  it.each([
    ["Claude Code", () => jsonEntry(".mcp.json")],
    ["Grok Build (formerly Cursor)", () => jsonEntry(".cursor/mcp.json")],
    ["Codex", () => tomlEntry(".codex/config.toml")],
  ])(
    "%s's file starts it, speaking only protocol on standard output",
    async (_tool, entryOf) => {
      const entry = entryOf();
      expect([entry.command, ...entry.args]).toEqual([
        "npx",
        "--no",
        `nextly@${getCoreVersion()}`,
        "mcp",
      ]);
      const spoken = await speak(entry.command, entry.args);
      const init = spoken.messages.find(
        m => (m as { id?: unknown }).id === 1
      ) as {
        result?: { serverInfo?: { name?: string } };
      };
      expect(init.result?.serverInfo?.name, spoken.stderr).toBeTruthy();
      const list = spoken.messages.find(
        m => (m as { id?: unknown }).id === 2
      ) as {
        result?: { tools?: unknown[] };
      };
      expect(Array.isArray(list.result?.tools), spoken.stderr).toBe(true);
      // Every line on standard output is a protocol message.
      for (const message of spoken.messages) {
        expect((message as { jsonrpc?: unknown }).jsonrpc).toBe("2.0");
      }
    },
    60_000
  );

  it("starts from a folder inside the project, as a coding tool opened there starts it", async () => {
    const inside = join(project, "src", "app");
    mkdirSync(inside, { recursive: true });
    const entry = jsonEntry(".mcp.json");
    const spoken = await speak(entry.command, entry.args, inside);
    const init = spoken.messages.find(
      m => (m as { id?: unknown }).id === 1
    ) as { result?: { serverInfo?: { name?: string } } };
    expect(init.result?.serverInfo?.name, spoken.stderr).toBeTruthy();
  }, 60_000);
});
