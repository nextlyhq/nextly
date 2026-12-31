/**
 * Runs the real `create-nextly-app` program in-process against a temporary
 * folder, with fake package managers first on PATH. Each fake records the
 * arguments it was run with and, for `install`, writes its own lockfile, so a
 * test sees which manager installed, with what, and what it left behind,
 * offline and in milliseconds. The prompts and telemetry are mocked by the
 * test file itself (vi.mock is per file); this module only reads what they
 * recorded.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { vi } from "vitest";

import { buildProgram } from "../program";
import type { UsageDeps } from "../usage-data/run";

/** The repository's templates, read in place so nothing is downloaded. */
export const TEMPLATES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../templates"
);

/** The version each fake manager reports. */
export const FAKE_VERSIONS = {
  npm: "10.9.0",
  pnpm: "10.18.0",
  yarn: "4.9.2",
  bun: "1.1.30",
} as const;

export const LOCKFILES = {
  npm: "package-lock.json",
  pnpm: "pnpm-lock.yaml",
  yarn: "yarn.lock",
  bun: "bun.lock",
} as const;

export const USER_AGENTS = {
  npm: "npm/10.9.0 node/v24.21.0 linux x64",
  pnpm: "pnpm/10.18.0 npm/? node/v24.21.0 linux x64",
  yarn: "yarn/4.9.2 npm/? node/v24.21.0 linux x64",
  bun: "bun/1.1.30 npm/? node/v24.21.0 linux x64",
} as const;

export type Manager = keyof typeof FAKE_VERSIONS;

const FAKE_PM = `
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
const [manager, ...args] = process.argv.slice(2);
appendFileSync(process.env.FAKE_PM_LOG, JSON.stringify({ manager, args, cwd: process.cwd() }) + "\\n");
const versions = ${JSON.stringify(FAKE_VERSIONS)};
const lockfiles = ${JSON.stringify(LOCKFILES)};
// The project's own nextly, as each runner spells it: yarn puts it first,
// npx after --no, pnpm after exec and bun after run. Run for real where a
// test names the CLI to run.
const nextlyAt =
  args[0] === "nextly"
    ? 1
    : ["exec", "--no", "run"].includes(args[0]) && args[1] === "nextly"
      ? 2
      : -1;
// Files a test has the project's nextly commands leave behind, as opening
// a SQLite database does.
if (nextlyAt > 0 && process.env.FAKE_NEXTLY_WRITES) {
  for (const file of JSON.parse(process.env.FAKE_NEXTLY_WRITES)) {
    mkdirSync(path.dirname(path.join(process.cwd(), file)), { recursive: true });
    writeFileSync(path.join(process.cwd(), file), "local state\\n");
  }
}
if (nextlyAt > 0 && process.env.FAKE_NEXTLY_BIN) {
  const ran = spawnSync(
    process.execPath,
    [process.env.FAKE_NEXTLY_BIN, ...args.slice(nextlyAt)],
    { stdio: "inherit" }
  );
  process.exit(ran.status ?? 1);
}
if (args[0] === "--version" || args[0] === "-v") {
  process.stdout.write(versions[manager] + "\\n");
} else if (args[0] === "install" || args[0] === "add" || args[0] === "i") {
  // A tool that fails quoting a value it was given, as a driver may.
  if (process.env.FAKE_PM_FAIL_WITH) {
    process.stderr.write("install failed: " + process.env.FAKE_PM_FAIL_WITH + "\\n");
    process.exit(1);
  }
  writeFileSync(path.join(process.cwd(), lockfiles[manager]), "fake lockfile\\n");
  // The packages a test links in place of an install, by name.
  for (const [name, target] of Object.entries(JSON.parse(process.env.FAKE_PM_LINKS ?? "{}"))) {
    const link = path.join(process.cwd(), "node_modules", name);
    // Linked once: an app adding Nextly gets several installs (Nextly's
    // packages, then its tooling as dev dependencies), and linking again over
    // the first link would fail the second.
    if (existsSync(link)) continue;
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(target, link, "junction");
  }
  // An install that takes this long, for a test that interrupts it.
  if (process.env.FAKE_PM_HANG_MS) {
    setTimeout(() => {}, Number(process.env.FAKE_PM_HANG_MS));
  }
}
`;

/** The git settings every scaffold test commits with. */
export const GIT_IDENTITY = [
  "[user]",
  "\tname = Scaffold Test",
  "\temail = scaffold-test@example.com",
  "[init]",
  "\tdefaultBranch = main",
  "[commit]",
  "\tgpgsign = false",
  "",
].join("\n");

/** Runs git in `cwd` with the test's settings: its trimmed output. */
export function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
}

/**
 * This process's environment without the database variables a test blanks,
 * so a command run in a project reads its database from the project's .env.
 */
export function envForProject(): NodeJS.ProcessEnv {
  const { DATABASE_URL: _url, DB_DIALECT: _dialect, ...rest } = process.env;
  return rest;
}

/** The repository's own built nextly CLI, which a test can run for real. */
const NEXTLY_BIN = path.resolve(
  TEMPLATES,
  "../packages/nextly/dist/cli/nextly.mjs"
);

/** Whether the repository's nextly is built, so its CLI can run. */
export const NEXTLY_BUILT = existsSync(NEXTLY_BIN);

/**
 * Makes the fake managers run the project's `nextly` commands with the
 * repository's built CLI, and their install link the packages it reads
 * (nextly and the SQLite adapter) into the project's node_modules.
 */
export function useRealNextly(): void {
  const packages = path.resolve(TEMPLATES, "../packages");
  vi.stubEnv("FAKE_NEXTLY_BIN", NEXTLY_BIN);
  vi.stubEnv(
    "FAKE_PM_LINKS",
    JSON.stringify({
      nextly: path.join(packages, "nextly"),
      "@nextlyhq/adapter-sqlite": path.join(packages, "adapter-sqlite"),
    })
  );
}

/** A Blank config that declares one collection in code, for its types and first migration. */
export const CONFIG_WITH_POSTS = `import { defineConfig } from "nextly/config";

export default defineConfig({
  collections: [
    {
      slug: "posts",
      fields: [{ name: "title", type: "text", required: true }],
    },
  ],
  singles: [],
  typescript: {
    outputFile: "./src/types/generated/nextly-types.ts",
  },
});
`;

/**
 * A copy of the repository's templates in `dir`, for `--local-template`, with
 * the Blank template's config replaced where `blankConfig` is given.
 */
export async function copyTemplates(
  dir: string,
  blankConfig?: string
): Promise<string> {
  const copy = path.join(dir, "templates");
  await cp(TEMPLATES, copy, { recursive: true });
  if (blankConfig !== undefined) {
    await writeFile(path.join(copy, "blank", "nextly.config.ts"), blankConfig);
  }
  return copy;
}

export interface FakeRun {
  /** Every call to a fake manager, in order. */
  calls(): Promise<{ manager: string; args: string[]; cwd: string }[]>;
}

/** Puts npm, pnpm, Yarn and Bun fakes, and npx and bunx, first on PATH; undone by restoreEnv. */
export async function installFakeManagers(dir: string): Promise<FakeRun> {
  const bin = path.join(dir, "fake-bin");
  const log = path.join(dir, "fake-pm.log");
  await mkdir(bin, { recursive: true });
  await writeFile(log, "");
  await writeFile(path.join(bin, "fake-pm.mjs"), FAKE_PM);
  // npx and bunx too: a project's own commands run through them, as the
  // features step runs `nextly plugins add`, and the real ones would fetch.
  for (const manager of [...Object.keys(FAKE_VERSIONS), "npx", "bunx"]) {
    const unix = path.join(bin, manager);
    await writeFile(
      unix,
      // The script's own folder by parameter expansion, so the fake runs on
      // a PATH that holds no other program (a test without git has one).
      `#!/bin/sh\nexec "${process.execPath}" "\${0%/*}/fake-pm.mjs" ${manager} "$@"\n`
    );
    await chmod(unix, 0o755);
    await writeFile(
      path.join(bin, `${manager}.cmd`),
      `@"${process.execPath}" "%~dp0fake-pm.mjs" ${manager} %*\r\n`
    );
  }
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("FAKE_PM_LOG", log);
  // A new project outside a repository gets a first commit, made by the real
  // git with an identity of the test's own, never the developer's settings.
  const gitConfig = path.join(dir, "gitconfig");
  await writeFile(gitConfig, GIT_IDENTITY);
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  return {
    async calls() {
      const text = await readFile(log, "utf-8");
      return text
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line) as never);
    },
  };
}

export async function makeWorkdir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

/**
 * Removes a folder `makeWorkdir` made. On Windows a file just written or a
 * folder a child process just ran in can stay held for a moment after the
 * process that used it exits (the virus scanner and the indexer open new files
 * too), and removing the folder then fails with EBUSY or ENOTEMPTY. Node's
 * `rm` retries exactly those errors, with a growing pause, when asked to.
 */
export async function removeWorkdir(dir: string): Promise<void> {
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

/** How a test runs the program: its folder, its standard input, its usage data. */
export interface CliOptions {
  cwd: string;
  stdin?: string;
  tty?: boolean;
  /** What the run's usage data is opened with (a receiver, a folder of settings). */
  usage?: UsageDeps;
}

/**
 * Runs `create-nextly-app <args>` in `cwd`, with `stdin` as its standard input
 * (no terminal unless `tty`). Resolves with the exit code: 0 when the action
 * returned, otherwise the code `process.exit` was called with.
 */
export async function runCli(
  args: string[],
  options: CliOptions
): Promise<number> {
  const input = Readable.from(
    options.stdin === undefined ? [] : [options.stdin]
  ) as Readable & { isTTY?: boolean };
  if (options.tty) input.isTTY = true;
  vi.spyOn(process, "cwd").mockReturnValue(options.cwd);
  let exitCode: number | undefined;
  vi.spyOn(process, "exit").mockImplementation(code => {
    exitCode ??= Number(code ?? 0);
    throw new ExitCalled(Number(code ?? 0));
  });
  process.exitCode = undefined;
  try {
    await buildProgram({
      stdin: input,
      ...(options.usage ? { usage: options.usage } : {}),
    })
      .exitOverride()
      .configureOutput({
        writeOut: text => recordOutput(text),
        writeErr: text => recordOutput(text),
      })
      .parseAsync(args, { from: "user" });
  } catch (error) {
    if (exitCode !== undefined) return exitCode;
    if (error instanceof ExitCalled) return error.code;
    const code = (error as { exitCode?: number }).exitCode;
    if (typeof code === "number") return code;
    throw error;
  } finally {
    returnToStartFolder();
    // Set by the program where it must not exit early; never the test's.
    const set = process.exitCode;
    process.exitCode = undefined;
    if (exitCode === undefined && set !== undefined) exitCode = Number(set);
  }
  return exitCode ?? 0;
}

/** The folder this test process runs in, read before any test mocks `process.cwd()`. */
const START_FOLDER = process.cwd();

/**
 * Moves this test process back into the folder it started in. `runCli` fakes
 * `process.cwd()` rather than changing folder, but on Windows execa's command
 * lookup (cross-spawn) changes into a command's `cwd` to find it and then
 * back into whatever `process.cwd()` answers: the faked folder, for real.
 * Windows refuses to remove a folder a process stands in, so `removeWorkdir`
 * then retried until the test's hook timed out. A worker thread cannot change
 * folder (its `chdir` is marked disabled), so nothing moved it either.
 */
function returnToStartFolder(): void {
  if ("disabled" in process.chdir) return;
  process.chdir(START_FOLDER);
}

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

/** Everything the run printed, through any route the tests capture. */
export const printed: string[] = [];

export function recordOutput(...parts: unknown[]): void {
  printed.push(parts.map(part => String(part)).join(" "));
}

/** Routes console and raw stream writes into `printed`. */
export function captureConsole(): void {
  printed.length = 0;
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts) =>
      recordOutput(...parts)
    );
  }
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    recordOutput(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    recordOutput(chunk);
    return true;
  });
}

/** The flags that make a run touch nothing outside its folder. */
export const HERMETIC = ["--local-template", TEMPLATES, "--no-skills"];
