/**
 * `nextly mcp` run as a coding tool runs it: its own process, standard input closed, nothing at a
 * terminal. Each refusal leaves standard output empty, writes its one line to standard error and
 * ends with an error, and loads nothing:
 *
 * - AI turned off by `NEXTLY_AI=off`, and by `ai: "off"` in the config, with the package installed:
 *   the line names the setting, and the package's stdio entry is never imported;
 * - the package missing, and at another version: the line names the install of core's exact
 *   version, and the package manager is never started;
 * - a database that is not on this machine, with the package installed: the line names `--site`,
 *   and the stdio entry is never imported.
 *
 * The package is a stand-in in the project's `node_modules` whose stdio entry writes a marker file
 * when it is imported, so "nothing loaded" is something the test can see; and the package manager
 * is a stand-in on `PATH` that records any run of it.
 *
 * What separates a correct loader from a plausible broken one: a check made after the entry is
 * imported (the marker appears); a refusal that writes to standard output, or more than its one
 * line; an install line naming a range or `latest`; and an install made with nobody to ask.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { definedConfigProject } from "../../__tests__/helpers/defined-config-project";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

const CORE_VERSION = (
  JSON.parse(
    readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")
  ) as { version: string }
).version;

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A project with `config` as its configuration, the stand-in package at `version` (or none), and a recording package manager. */
function project(
  config: string,
  version: string | null
): { cwd: string; marker: string; ran: string; env: Record<string, string> } {
  const cwd = definedConfigProject(config);
  made.push(cwd);
  const marker = join(cwd, "stdio-imported.txt");
  const ran = join(cwd, "pnpm-ran.txt");
  if (version !== null) {
    const folder = join(cwd, "node_modules", "@nextlyhq", "plugin-mcp");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "package.json"),
      JSON.stringify({
        name: "@nextlyhq/plugin-mcp",
        version,
        type: "module",
        exports: { "./stdio": { default: "./stdio.js" } },
      })
    );
    writeFileSync(
      join(folder, "stdio.js"),
      'import { writeFileSync } from "node:fs";\n' +
        'writeFileSync(process.env.MCP_STDIO_MARKER, "imported");\n' +
        // A package's own log line, as a plugin might print one: it must not reach standard output.
        'console.log("a log line from the package");\n' +
        'export async function startStdioServer() { throw new Error("the stand-in serves nothing"); }\n'
    );
  }
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  for (const manager of ["pnpm", "npm", "yarn", "bun"]) {
    const path = join(bin, manager);
    writeFileSync(path, `#!/bin/sh\necho "$0 $*" >> "${ran}"\n`);
    chmodSync(path, 0o755);
  }
  return {
    cwd,
    marker,
    ran,
    env: {
      MCP_STDIO_MARKER: marker,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      DB_DIALECT: "sqlite",
      DATABASE_URL: `file:${join(cwd, "site.db")}`,
      NEXTLY_AI: "",
    },
  };
}

/** `nextly mcp` with standard input closed, as a coding tool's run that has nobody to ask. */
function mcp(cwd: string, env: Record<string, string | undefined>) {
  return runNextly(["mcp"], cwd, env, NEXTLY_RUN_TIMEOUT, "closed");
}

/** The lines of `stderr` that are the command's own refusals. */
function refusals(stderr: string): string[] {
  return stderr.split("\n").filter(line => line.startsWith("✗ nextly mcp · "));
}

describe("`nextly mcp` started in a folder inside the project", () => {
  it(
    "works from the root of a project Nextly set up, as the coding tools' entries name it from",
    async () => {
      // AI turned off in the root's configuration: a refusal naming it shows that file was read.
      const p = project('{ ai: "off" }', CORE_VERSION);
      const deep = join(p.cwd, "src", "deep");
      mkdirSync(deep, { recursive: true });
      // Without Nextly's record, a folder inside is taken as given: the root's file is not found.
      const unanchored = await mcp(deep, p.env);
      expect(unanchored.stderr).not.toMatch(/AI is turned off by `ai: "off"`/);

      writeFileSync(
        join(p.cwd, ".nextly-agents.json"),
        JSON.stringify({ version: 1, files: {} })
      );
      const ran = await mcp(deep, p.env);
      expect(ran.stdout).toBe("");
      expect(refusals(ran.stderr)).toEqual([
        expect.stringMatching(
          /AI is turned off by `ai: "off"` in the Nextly config.*\(MCP_AI_TURNED_OFF\)$/
        ),
      ]);
    },
    NEXTLY_RUN_TIMEOUT * 2
  );

  it(
    "reads the environment files of that root, before anything is loaded",
    async () => {
      // AI turned off in the root's `.env` alone: a refusal naming it shows that file was read.
      const p = project("{}", CORE_VERSION);
      const deep = join(p.cwd, "src", "deep");
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(p.cwd, ".env"), "NEXTLY_AI=off\n");
      writeFileSync(
        join(p.cwd, ".nextly-agents.json"),
        JSON.stringify({ version: 1, files: {} })
      );
      const ran = await mcp(deep, { ...p.env, NEXTLY_AI: undefined });
      expect(ran.stdout).toBe("");
      expect(refusals(ran.stderr)).toEqual([
        expect.stringMatching(
          /AI is turned off by `NEXTLY_AI=off`.*\(MCP_AI_TURNED_OFF\)$/
        ),
      ]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("`nextly mcp` with nobody to ask", () => {
  it(
    "refuses under NEXTLY_AI=off, naming it, before the package is loaded",
    async () => {
      const p = project("{}", CORE_VERSION);
      const ran = await mcp(p.cwd, { ...p.env, NEXTLY_AI: "off" });
      expect(ran.stdout).toBe("");
      expect(ran.status, ran.stderr).toBe(2);
      expect(refusals(ran.stderr)).toEqual([
        expect.stringMatching(
          /AI is turned off by `NEXTLY_AI=off`.*\(MCP_AI_TURNED_OFF\)$/
        ),
      ]);
      expect(existsSync(p.marker)).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    'refuses under ai: "off" in the config, naming it, before the package is loaded',
    async () => {
      const p = project('{ ai: "off" }', CORE_VERSION);
      const ran = await mcp(p.cwd, p.env);
      expect(ran.stdout).toBe("");
      expect(ran.status, ran.stderr).toBe(2);
      expect(refusals(ran.stderr)).toEqual([
        expect.stringMatching(
          /AI is turned off by `ai: "off"` in the Nextly config.*\(MCP_AI_TURNED_OFF\)$/
        ),
      ]);
      expect(existsSync(p.marker)).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "names the install of core's exact version when the package is missing, installing nothing",
    async () => {
      const p = project("{}", null);
      const ran = await mcp(p.cwd, p.env);
      expect(ran.stdout).toBe("");
      expect(ran.status, ran.stderr).toBe(1);
      expect(refusals(ran.stderr)).toEqual([
        expect.stringContaining(
          `is not installed in this project, so no MCP server was started. Install it with \`pnpm add -D --save-exact @nextlyhq/plugin-mcp@${CORE_VERSION}\`, then restart your coding tool. (MCP_PACKAGE_MISSING)`
        ),
      ]);
      expect(existsSync(p.ran)).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "names the install of core's exact version when the package is at another, loading and installing nothing",
    async () => {
      const p = project("{}", "0.0.1-alpha.1");
      const ran = await mcp(p.cwd, p.env);
      expect(ran.stdout).toBe("");
      expect(ran.status, ran.stderr).toBe(1);
      expect(refusals(ran.stderr)).toEqual([
        expect.stringContaining(
          `@nextlyhq/plugin-mcp 0.0.1-alpha.1 is installed in this project, which is not the version of \`nextly\` it runs with, so no MCP server was started. Install the matching version with \`pnpm add -D --save-exact @nextlyhq/plugin-mcp@${CORE_VERSION}\``
        ),
      ]);
      expect(existsSync(p.marker)).toBe(false);
      expect(existsSync(p.ran)).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "refuses a database not on this machine, naming --site, before the package is loaded",
    async () => {
      const p = project("{}", CORE_VERSION);
      const ran = await mcp(p.cwd, {
        ...p.env,
        DB_DIALECT: "postgresql",
        DATABASE_URL: "postgres://nextly:nextly@db.example.com:5432/shop",
      });
      expect(ran.stdout).toBe("");
      expect(ran.status, ran.stderr).toBe(2);
      expect(refusals(ran.stderr)).toEqual([
        expect.stringMatching(
          /db\.example\.com:5432\/shop · PostgreSQL, which is not on this machine.*`nextly mcp --site <name>`.*\(MCP_LIVE_DATABASE\)$/
        ),
      ]);
      expect(existsSync(p.marker)).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "loads the package's stdio entry once every check passes (the control)",
    async () => {
      const p = project("{}", CORE_VERSION);
      const ran = await mcp(p.cwd, p.env);
      // The stand-in throws once imported, so the run ends with an error, after the marker.
      expect(ran.stdout).toBe("");
      expect(existsSync(p.marker), ran.stderr).toBe(true);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
