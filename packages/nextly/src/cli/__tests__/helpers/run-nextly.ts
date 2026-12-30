/**
 * The CLI run as a shell runs it: its own entry point, from source, in a
 * process of its own, for the tests that need what only a real process does,
 * such as loading the project's configuration.
 */
import { childLayoutArgs } from "../../../__tests__/storage-layout";
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ENTRY = fileURLToPath(new URL("../../nextly.ts", import.meta.url));

// The package's own path aliases, which the loader looks for beside the
// working directory, a project folder here.
const TSCONFIG = fileURLToPath(
  new URL("../../../../tsconfig.json", import.meta.url)
);
// The TypeScript loader, by its location here: a project folder has no
// `node_modules` of its own to find it in.
const TSX = pathToFileURL(
  join(
    dirname(createRequire(import.meta.url).resolve("tsx/package.json")),
    "dist/loader.mjs"
  )
).href;

/**
 * The arguments that start `entry`, a TypeScript entry point, as `runNextly`
 * starts the CLI's own: Node with the TypeScript loader, on the calling test
 * file's layout. For a test's own entry point beside the CLI's.
 */
export function entryArgs(entry: string): string[] {
  return ["--import", TSX, ...childLayoutArgs(), entry];
}

/** What a run from source needs in its environment: the package's path aliases. */
export const ENTRY_ENV: Readonly<Record<string, string>> = {
  TSX_TSCONFIG_PATH: TSCONFIG,
};

/** How long one command may take: each run compiles the CLI from source. */
export const NEXTLY_RUN_TIMEOUT = 120_000;

/**
 * Runs `nextly <args>` in `cwd` with this process's environment, telemetry
 * off, and `env` over it; a variable given as `undefined` is removed. It is
 * stopped after `timeoutMs`, `NEXTLY_RUN_TIMEOUT` unless said. Its standard
 * input is a pipe that stays open and sends nothing, or with `stdin: "closed"`
 * the null device, as `< /dev/null` gives a command in a shell. Its standard
 * output is a pipe, or the file at `stdoutFile`, as `> file` gives it, which
 * is read back once the run is over.
 *
 * Asynchronous, so the test worker keeps answering its runner while the CLI
 * compiles and runs, which can take tens of seconds.
 */
export function runNextly(
  args: string[],
  cwd: string,
  env: Record<string, string | undefined> = {},
  timeoutMs: number = NEXTLY_RUN_TIMEOUT,
  stdin: "open" | "closed" = "open",
  stdoutFile?: string
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    NEXTLY_TELEMETRY_DISABLED: "1",
    ...ENTRY_ENV,
  };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete merged[name];
    else merged[name] = value;
  }
  const file = stdoutFile === undefined ? undefined : openSync(stdoutFile, "w");
  return new Promise(settle => {
    // On the layout the calling test file runs on (`storage-layout`).
    const child = spawn(process.execPath, [...entryArgs(ENTRY), ...args], {
      cwd,
      env: merged,
      timeout: timeoutMs,
      stdio: [stdin === "closed" ? "ignore" : "pipe", file ?? "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    // A run that never started, timed out or was killed has no status of its
    // own; the reason goes with its output, which a failing assertion prints.
    const stopped: string[] = [];
    // Standard error is always piped; standard output is not where it is a file.
    child.stdout?.setEncoding("utf8").on("data", chunk => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", chunk => (stderr += chunk));
    child.on("error", error => stopped.push(`[runNextly] ${error.message}`));
    child.on("close", (status, signal) => {
      if (signal) stopped.push(`[runNextly] stopped by ${signal}`);
      if (file !== undefined && stdoutFile !== undefined) {
        closeSync(file);
        stdout = readFileSync(stdoutFile, "utf8");
      }
      settle({ status, stdout, stderr: [stderr, ...stopped].join("\n") });
    });
  });
}
