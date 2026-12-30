/**
 * Working on Nextly never counts as a real install. A build from this
 * repository carries no release stamp, so its usage data goes to the test
 * project however it is started (`scripts/release/stamp-usage-build.test.mjs`).
 * As a second layer, every script under `scripts/` that starts the playground,
 * or runs the `nextly` CLI or `create-nextly-app`, also marks the run's usage
 * data for the test project.
 *
 * The mark is `NEXTLY_TELEMETRY_PROJECT=test`, set by one helper
 * (`usage-data-test-project.mjs`) on the launcher's own environment. The
 * sender reads it; its own tests show the mark picks the test project. These
 * tests run each launcher and read the environment its first child really
 * gets, and they fail when a new launcher is not sorted.
 *
 * The playground's package.json scripts carry no mark: a wrapper process that
 * set it stood between pnpm and `next dev`, and stopping it left the server
 * running. They run the workspace's unstamped build, which the stamp rule
 * already sends to the test project. The one exception, the upgrade-gate
 * recorder, runs a published release, so it marks its own environment
 * (tested below).
 *
 * @module telemetry-test-project.test
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { markTestProject } from "./usage-data-test-project.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = file => readFileSync(path.join(ROOT, file), "utf8");
const scriptsOf = file => JSON.parse(read(file)).scripts;

/** Commands that start the playground or a Nextly CLI, or run its code. */
const LAUNCHING_COMMANDS = new Set(["next", "nextly", "tsx", "create-nextly-app"]);
/** `next` subcommands that run no site: they only write files. */
const NEXT_WITHOUT_A_SITE = new Set(["typegen", "lint", "info", "telemetry"]);

/** Each command of a package.json script: `a && b` is two. */
function commandsOf(script) {
  return script.split(/&&|\|\||;/).map(part => part.trim()).filter(Boolean);
}

/** Whether a command, as written, starts something that may send usage data. */
function launches(command) {
  const [first, second] = command.split(/\s+/);
  if (!LAUNCHING_COMMANDS.has(first)) return false;
  return !(first === "next" && NEXT_WITHOUT_A_SITE.has(second));
}

describe("the mark", () => {
  it("is set for the test project, over any value the environment had", () => {
    const env = { PATH: "/bin", NEXTLY_TELEMETRY_PROJECT: "production" };
    markTestProject(env);
    expect(env).toEqual({ PATH: "/bin", NEXTLY_TELEMETRY_PROJECT: "test" });
  });

  it("leaves usage data off when the run switched it off", () => {
    const env = { NEXTLY_TELEMETRY_DISABLED: "1" };
    markTestProject(env);
    expect(env.NEXTLY_TELEMETRY_DISABLED).toBe("1");
  });
});

describe("package.json scripts", () => {
  it("no root script starts the site or a CLI except through a marked launcher", () => {
    const direct = [];
    for (const [name, script] of Object.entries(scriptsOf("package.json"))) {
      for (const command of commandsOf(script)) {
        // `pnpm --filter playground exec <command>` skips the playground's own
        // scripts, so the command it runs is judged as if written here.
        const exec = /--filter[= ]playground exec (.+)$/.exec(command);
        if (launches(exec ? exec[1] : command)) direct.push(`${name}: ${command}`);
      }
    }
    expect(direct).toEqual([]);
  });
});

/**
 * The scripts under scripts/ that start the playground or run a Nextly CLI.
 * Each marks its own environment with `markTestProject`, or switches usage
 * data off.
 */
const LAUNCHERS = {
  "scripts/dev-playground.mjs": "marks", // the seed and `next dev`
  "scripts/visual-check/server.mjs": "marks", // the playground's production server
  "scripts/check-scaffold-cli-scripts.mjs": "marks", // `nextly help <command>`
  "scripts/consumer-types.mjs": "marks", // the packed create-nextly-app
  "scripts/installed-cache-components-app.mjs": "marks", // `next start` on an app with a packed nextly
  "scripts/standalone-first-party-plugin-app.mjs": "marks", // a standalone build's server.js, copied away from the app
  "scripts/check-cli-startup.mjs": "off", // times the built CLI with usage data off
  "scripts/scaffold-first-deploy-check.mjs": "off", // a scaffolded project's own CLI, usage data off
};

/** Scripts the tripwire below matches that start neither: why, for each. */
const NOT_LAUNCHERS = {
  "scripts/check-agent-contract.mjs": "names create-nextly-app's templates; runs git only",
  "scripts/check-comment-convention.mjs": "reads files under apps/playground; runs git only",
  "scripts/check-docs-claims/links.mjs": "mentions create-nextly-app in a comment; runs git only",
  "scripts/check-skills-installer.mjs": "runs the agent-skills installer, not a Nextly CLI",
  "scripts/gate-scope.mjs": "classifies changed paths under apps/playground; runs git only",
};

/**
 * A script that can start processes and names the playground, the CLI or the
 * installer. It is a tripwire, not a proof: a new match must be sorted into
 * one of the two lists above, which is the moment someone decides.
 */
const SPAWNS = /from "node:child_process"/;
const NAMES_A_LAUNCH_TARGET =
  /\bcreate-nextly-app\b|["']nextly\.mjs["']|cli\/nextly\.mjs|["']next["']\s*,\s*["'](?:dev|start)["']|\bnext (?:dev|start)\b|["']apps["']\s*,\s*["']playground["']|apps\/playground|productionServerEnv/;

function scriptFiles() {
  const listed = spawnSync("git", ["ls-files", "scripts/*.mjs", "scripts/**/*.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout.split("\n").filter(file => file && !file.endsWith(".test.mjs"));
}

const scratch = mkdtempSync(path.join(tmpdir(), "test-project-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * Loaded before a launcher: replaces every child_process function with one
 * that writes what the first child would have received, then ends the run.
 * `syncBuiltinESMExports` carries the replacement into the launchers' named
 * imports (`import { spawn } from "node:child_process"`).
 */
const RECORDER = path.join(scratch, "record-first-child.mjs");
writeFileSync(
  RECORDER,
  `import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { writeFileSync } from "node:fs";
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  childProcess[name] = (...args) => {
    const options = args.find(a => a && typeof a === "object" && !Array.isArray(a));
    const env = options?.env ?? process.env;
    writeFileSync(process.env.RECORD_FIRST_CHILD, JSON.stringify({
      call: name,
      command: String(args[0]),
      project: env.NEXTLY_TELEMETRY_PROJECT ?? null,
    }));
    process.exit(0);
  };
}
syncBuiltinESMExports();
`
);

/** A port nothing listens on, so a launcher that probes it finds it free. */
async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

/** What the first child a launcher starts would receive, run under the recorder. */
function firstChild(nodeArgs, name, extraEnv = {}) {
  const record = path.join(scratch, `${name}.json`);
  // A file URL, not a path: on Windows Node reads `C:\...` as a URL scheme.
  const run = spawnSync(process.execPath, ["--import", pathToFileURL(RECORDER).href, ...nodeArgs], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
    // The shell names production: the launcher must override it.
    env: { ...process.env, ...extraEnv, NEXTLY_TELEMETRY_PROJECT: "production", RECORD_FIRST_CHILD: record },
  });
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(record, "utf8"));
  } catch {
    throw new Error(`${name} started no child (exit ${run.status}): ${run.stderr}${run.stdout}`);
  }
  return recorded;
}

/** How to bring each marking launcher to its first child, with nothing real started. */
const RUNS = {
  "scripts/dev-playground.mjs": async () => {
    // Its first child is the workspace build, after the pre-flight checks,
    // which copy the playground's .env from its example when there is none.
    // A copy this run made is removed again; one that was there is kept.
    const envFile = path.join(ROOT, "apps/playground/.env");
    const hadEnv = existsSync(envFile);
    try {
      return firstChild(["scripts/dev-playground.mjs"], "dev-playground");
    } finally {
      if (!hadEnv) rmSync(envFile, { force: true });
    }
  },
  "scripts/visual-check/server.mjs": async () => {
    const port = await freePort();
    const start = `import(${JSON.stringify(pathToFileURL(path.join(ROOT, "scripts/visual-check/server.mjs")).href)}).then(m => m.startProductionServer({ port: ${port}, keep: false, log() {} }))`;
    return firstChild(["--input-type=module", "-e", start], "visual-check-server");
  },
  "scripts/check-scaffold-cli-scripts.mjs": async () => {
    const project = mkdtempSync(path.join(scratch, "scaffold-"));
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { db: "nextly migrate" } }));
    return firstChild(["scripts/check-scaffold-cli-scripts.mjs", project, path.join(project, "cli.mjs")], "scaffold");
  },
  "scripts/installed-cache-components-app.mjs": async () => {
    // `--verify` starts the app's production server once a build is there.
    const app = mkdtempSync(path.join(scratch, "installed-app-"));
    mkdirSync(path.join(app, ".next"));
    writeFileSync(path.join(app, ".next", "BUILD_ID"), "test");
    return firstChild(["scripts/installed-cache-components-app.mjs", "--verify", app], "installed-app");
  },
  "scripts/standalone-first-party-plugin-app.mjs": async () => {
    // `--verify` serves the app's standalone build once one is there.
    const app = mkdtempSync(path.join(scratch, "standalone-app-"));
    mkdirSync(path.join(app, ".next", "standalone"), { recursive: true });
    writeFileSync(path.join(app, ".next", "standalone", "server.js"), "");
    return firstChild(["scripts/standalone-first-party-plugin-app.mjs", "--verify", app], "standalone-app");
  },
  "scripts/consumer-types.mjs": async () => {
    const tarballs = mkdtempSync(path.join(scratch, "tarballs-"));
    writeFileSync(path.join(tarballs, "create-nextly-app.tgz"), "");
    return firstChild(
      ["scripts/consumer-types.mjs", "--tarballs", tarballs, "--work", mkdtempSync(path.join(scratch, "work-"))],
      "consumer-types"
    );
  },
};

describe("launchers under scripts/", () => {
  it("every launcher that marks is run below", () => {
    const marking = Object.entries(LAUNCHERS)
      .filter(([, how]) => how === "marks")
      .map(([file]) => file);
    expect(Object.keys(RUNS).sort()).toEqual(marking.sort());
  });

  it.each(Object.keys(RUNS))("%s gives its first child the mark, over the shell's production", async file => {
    const child = await RUNS[file]();
    expect(child.project).toBe("test");
  });

  it("scripts/check-cli-startup.mjs runs the CLI with usage data off", () => {
    expect(read("scripts/check-cli-startup.mjs")).toMatch(/NEXTLY_TELEMETRY_DISABLED: "1"/);
  });

  it("scripts/scaffold-first-deploy-check.mjs runs the project's CLI with usage data off", () => {
    expect(read("scripts/scaffold-first-deploy-check.mjs")).toMatch(/NEXTLY_TELEMETRY_DISABLED: "1"/);
  });

  it("every script that may start the playground or a CLI is sorted into a list", () => {
    const unsorted = scriptFiles().filter(file => {
      const source = read(file);
      return (
        SPAWNS.test(source) &&
        NAMES_A_LAUNCH_TARGET.test(source) &&
        !(file in LAUNCHERS) &&
        !(file in NOT_LAUNCHERS)
      );
    });
    expect(unsorted).toEqual([]);
  });

  it("each listed script still exists and still meets the tripwire", () => {
    const files = new Set(scriptFiles());
    const stale = [...Object.keys(LAUNCHERS), ...Object.keys(NOT_LAUNCHERS)].filter(
      file => !files.has(file) || !(SPAWNS.test(read(file)) && NAMES_A_LAUNCH_TARGET.test(read(file)))
    );
    expect(stale).toEqual([]);
  });
});

// The one launcher outside scripts/ that runs a published release, whose
// stamp would otherwise send its CLI's usage data to production.
describe("the playground's upgrade-gate recorder", () => {
  it("gives its first child the mark, over the shell's production", () => {
    const child = firstChild(
      ["--import", "tsx", "apps/playground/upgrade-gate/record.ts"],
      "upgrade-gate-record",
      // Unreachable addresses: the run is stopped at its first child,
      // before anything connects.
      { TEST_POSTGRES_URL: "postgresql://127.0.0.1:1/none", TEST_MYSQL_URL: "mysql://127.0.0.1:1/none" }
    );
    expect(child.call).toBe("execFile");
    expect(child.project).toBe("test");
  });
});
