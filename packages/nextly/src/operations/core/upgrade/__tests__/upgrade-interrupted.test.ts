/**
 * `nextly upgrade` stopped with Ctrl+C while the package manager runs ends with 130, as text and
 * under `--json`, whose one document still says how it ended.
 *
 * A real process: the CLI from source, in a project whose package manager is a stand-in `npm`
 * first on its PATH that hangs when asked which releases exist, the first thing the upgrade asks.
 * The stop is sent to the command's process group, as a terminal sends it.
 *
 * What would separate a correct command from a plausible broken one: the stop taken for a failure
 * (exit 1) by the run path the command now goes through; the command left waiting on a manager it
 * should have stopped; under `--json`, no document, or one that says the run ended well.
 *
 * POSIX only: Windows has no process groups and no such signals.
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ENTRY_ENV,
  entryArgs,
  NEXTLY_RUN_TIMEOUT,
} from "../../../../cli/__tests__/helpers/run-nextly";

const ENTRY = fileURLToPath(
  new URL("../../../../cli/nextly.ts", import.meta.url)
);

/** The stand-in `npm`: asked anything, it starts a child, writes both ids down and waits. */
const STAND_IN = `#!/bin/sh
sleep 120 &
echo "$$ $!" >> "$PIDS"
wait
exit 1
`;

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "nextly-upgrade-stopped-"));
  mkdirSync(join(folder, "bin"));
  writeFileSync(join(folder, "bin", "npm"), STAND_IN);
  chmodSync(join(folder, "bin", "npm"), 0o755);
  const project = join(folder, "project");
  mkdirSync(join(project, "node_modules", "nextly"), { recursive: true });
  // Where the search for a workspace's own lockfile stops.
  mkdirSync(join(project, ".git"));
  writeFileSync(
    join(project, "package.json"),
    '{ "name": "x", "dependencies": { "nextly": "1.0.0" } }\n'
  );
  writeFileSync(
    join(project, "package-lock.json"),
    '{ "lockfileVersion": 3 }\n'
  );
  writeFileSync(
    join(project, "node_modules", "nextly", "package.json"),
    '{ "name": "nextly", "version": "1.0.0" }'
  );
});
afterEach(() => {
  // Whatever the test found, nothing it started outlives it.
  for (const pid of managerPids()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already ended.
    }
  }
  rmSync(folder, { recursive: true, force: true });
});

/** The stand-in's process ids, and its child's, as it wrote them. */
function managerPids(): number[] {
  try {
    return readFileSync(join(folder, "pids"), "utf8")
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter(pid => pid > 0);
  } catch {
    return [];
  }
}

/** Whether the stand-in has started its child. */
function managerStarted(): boolean {
  return managerPids().length === 2;
}

/** Runs `nextly <args>` in the project, stops it once the manager waits, and answers how it ended. */
function stoppedRun(
  args: readonly string[]
): Promise<{ code: number | string; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [...entryArgs(ENTRY), ...args], {
    cwd: join(folder, "project"),
    // In a group of its own, as a terminal's foreground job is.
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...ENTRY_ENV,
      NEXTLY_TELEMETRY_DISABLED: "1",
      PATH: `${join(folder, "bin")}:${process.env.PATH ?? ""}`,
      PIDS: join(folder, "pids"),
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => (stdout += String(chunk)));
  child.stderr.on("data", chunk => (stderr += String(chunk)));
  const watch = setInterval(() => {
    if (!managerStarted()) return;
    clearInterval(watch);
    // A moment for the manager to be waited on, then Ctrl+C to the whole group.
    setTimeout(() => process.kill(-(child.pid ?? 0), "SIGINT"), 300);
  }, 50);
  return new Promise(resolve => {
    child.on("exit", (code, signal) => {
      clearInterval(watch);
      resolve({ code: code ?? signal ?? "none", stdout, stderr });
    });
  });
}

describe.skipIf(process.platform === "win32")(
  "nextly upgrade, stopped while the package manager runs",
  () => {
    it(
      "ends with 130",
      async () => {
        const run = await stoppedRun(["upgrade", "9.9.9"]);
        expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(130);
      },
      NEXTLY_RUN_TIMEOUT
    );

    it(
      "ends with 130 under --json, its one document saying so",
      async () => {
        const run = await stoppedRun(["upgrade", "9.9.9", "--json"]);
        expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(130);
        const lines = run.stdout.split("\n").filter(line => line !== "");
        expect(lines, run.stderr).toHaveLength(1);
        expect(JSON.parse(lines[0] ?? "")).toMatchObject({
          operation: "upgrade",
          ok: false,
          exitCode: 130,
        });
      },
      NEXTLY_RUN_TIMEOUT
    );
  }
);
