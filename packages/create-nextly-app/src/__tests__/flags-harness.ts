/**
 * Runs the real `create-nextly-app` program in-process, as scaffold-harness
 * does, with standard output and standard error kept apart, so a test can
 * parse the one JSON document `--json` writes and read the notices written
 * beside it. The prompts and telemetry are mocked by each test file itself
 * (vi.mock is per file).
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { vi } from "vitest";

import type { SetupPlan } from "../plan";

import { ui } from "./clack-recorder";
import { type CliOptions, printed, runCli } from "./scaffold-harness";

/** The envelope the installer's `--json` document has, as far as tests read it. */
export interface JsonResult {
  schema: string;
  command: string;
  nextlyVersion: string;
  operation: string;
  ok: boolean;
  exitCode: number;
  target: unknown;
  actor: unknown;
  result: {
    path: string;
    plan: SetupPlan;
    recreate: string | null;
    created: unknown;
    next: string[];
    usageData: "on" | "off";
  } | null;
  plan: unknown;
  approval: unknown;
  job: unknown;
  page: unknown;
  errors: { code: string; message: string }[];
  warnings: { code: string; message: string }[];
}

export interface Run {
  code: number;
  /** Everything written to standard output. */
  stdout: string;
  /** Everything written to standard error, and every console line. */
  stderr: string;
  /** What the prompt layer showed, which a terminal would see on stdout. */
  shown: string;
}

/**
 * `fs.writeSync` as it was before any run spied on it. Read once, here: a
 * second run in the same test spies on the method again, and Vitest hands
 * back the spy already in place, so reading it inside `run` would make the
 * spy call itself for every write to another descriptor.
 */
const REAL_WRITE_SYNC = fs.writeSync;

/** Runs `create-nextly-app <args>`, keeping the two streams apart. */
export async function run(args: string[], options: CliOptions): Promise<Run> {
  // What was shown and asked starts empty; the answers the test set stay.
  ui.out.length = 0;
  ui.asked.length = 0;
  printed.length = 0;
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    out.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
    err.push(String(chunk));
    return true;
  });
  // The JSON document is written straight to file descriptor 1, so a run
  // that exits at once still writes it whole.
  vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    data: Uint8Array,
    offset?: number | null
  ) => {
    if (fd !== 1) return Reflect.apply(REAL_WRITE_SYNC, fs, [fd, data, offset]);
    out.push(
      Buffer.from(data)
        .subarray(offset ?? 0)
        .toString("utf8")
    );
    return data.length - (offset ?? 0);
  }) as typeof fs.writeSync);
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts) => {
      err.push(`${parts.map(String).join(" ")}\n`);
    });
  }
  const code = await runCli(args, options);
  return {
    code,
    stdout: out.join(""),
    // Commander's own errors, which runCli records apart.
    stderr: [...err, ...printed].join(""),
    shown: ui.out.join("\n"),
  };
}

/** The run's one JSON document, failing the test if stdout holds anything else. */
export function documentOf(result: Run): JsonResult {
  return JSON.parse(result.stdout) as JsonResult;
}

/** The plan a `--dry-run --json` run with `args` makes. */
export async function dryRunPlan(
  args: string[],
  options: { cwd: string; stdin?: string }
): Promise<SetupPlan> {
  const result = await run([...args, "--dry-run", "--json"], options);
  if (result.code !== 0) {
    throw new Error(
      `exit ${result.code}: ${result.stderr}\n${result.shown}\n${result.stdout}`
    );
  }
  const plan = documentOf(result).result?.plan;
  if (!plan) throw new Error(`no plan in ${result.stdout}`);
  return plan;
}

/** The flags that pin what the plan reads from this machine. */
export const PINNED = ["--package-manager", "pnpm", "--no-git"];

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
// The supported ranges, which the build inlines into the published CLI.
const RANGES = new URL(
  "../../../../scripts/framework-ranges.mjs",
  import.meta.url
).href;

let tsxLoader: string | undefined;

/**
 * tsx's loader as a URL, resolved from this package: the child runs in a
 * temporary folder, where `--import tsx` would find nothing.
 */
function tsx(): string {
  tsxLoader ??= execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'process.stdout.write(import.meta.resolve("tsx"))',
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" }
  );
  return tsxLoader;
}

/**
 * Runs the CLI's own entry as a separate process from source, both streams
 * piped and standard input closed, as an agent or a CI job runs it. The
 * ranges the build would inline are set, from where the build reads them,
 * before the entry loads.
 */
export function runChild(
  args: string[],
  options: {
    cwd: string;
    env?: Record<string, string>;
    /** Called with each chunk either stream writes, and the process. */
    onOutput?: (text: string, child: ChildProcess) => void;
    /** A module run in the child before the CLI loads, as its source. */
    preload?: string;
  }
): Promise<{ code: number; stdout: string; stderr: string }> {
  const ranges = `import { frameworkRanges } from ${JSON.stringify(RANGES)};\nglobalThis.__NEXTLY_FRAMEWORK_RANGES__ = frameworkRanges();`;
  const child = spawn(
    process.execPath,
    [
      "--import",
      tsx(),
      "--import",
      `data:text/javascript,${encodeURIComponent(ranges)}`,
      ...(options.preload
        ? [
            "--import",
            `data:text/javascript,${encodeURIComponent(options.preload)}`,
          ]
        : []),
      CLI,
      ...args,
    ],
    {
      cwd: options.cwd,
      env: {
        ...process.env,
        // No usage data from a test, whatever the machine has.
        NEXTLY_TELEMETRY_DISABLED: "1",
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    out.push(chunk);
    options.onOutput?.(chunk.toString("utf8"), child);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    err.push(chunk);
    options.onOutput?.(chunk.toString("utf8"), child);
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", code =>
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      })
    );
  });
}
