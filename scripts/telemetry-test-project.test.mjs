/**
 * Working on Nextly never counts as a real install: every way this
 * repository starts the playground, or runs the `nextly` CLI or
 * `create-nextly-app`, marks the run's usage data for the test project.
 *
 * The mark is `NEXTLY_TELEMETRY_PROJECT=test`, set by one helper
 * (`usage-data-test-project.mjs`). The sender reads it; its own tests show
 * the mark picks the test project. These tests show every launcher here
 * passes it on, and they fail when a new launcher does not.
 *
 * @module telemetry-test-project.test
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { withTestProject } from "./usage-data-test-project.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = file => readFileSync(path.join(ROOT, file), "utf8");
const scriptsOf = file => JSON.parse(read(file)).scripts;

/** Commands that start the playground or a Nextly CLI, or run its code. */
const LAUNCHING_COMMANDS = new Set(["next", "nextly", "tsx", "create-nextly-app"]);
/** `next` subcommands that run no site: they only write files. */
const NEXT_WITHOUT_A_SITE = new Set(["typegen", "lint", "info", "telemetry"]);
const RUNNER = "node ../../scripts/as-test-project.mjs ";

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
  it("is set for the test project, over any value the shell had", () => {
    const env = withTestProject({ PATH: "/bin", NEXTLY_TELEMETRY_PROJECT: "production" });
    expect(env).toEqual({ PATH: "/bin", NEXTLY_TELEMETRY_PROJECT: "test" });
  });

  it("leaves usage data off when the run switched it off", () => {
    const env = withTestProject({ NEXTLY_TELEMETRY_DISABLED: "1" });
    expect(env.NEXTLY_TELEMETRY_DISABLED).toBe("1");
  });

  it("does not change the environment it was given", () => {
    const given = { NEXTLY_TELEMETRY_PROJECT: "production" };
    withTestProject(given);
    expect(given.NEXTLY_TELEMETRY_PROJECT).toBe("production");
  });
});

describe("as-test-project.mjs", () => {
  const run = (args, env = process.env) =>
    spawnSync(process.execPath, [path.join(ROOT, "scripts/as-test-project.mjs"), ...args], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });

  it("gives the command it runs the mark, even when the shell names production", () => {
    const result = run(
      ["node", "-e", "process.stdout.write(String(process.env.NEXTLY_TELEMETRY_PROJECT))"],
      { ...process.env, NEXTLY_TELEMETRY_PROJECT: "production" }
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("test");
  });

  it("ends with the command's own exit code", () => {
    expect(run(["node", "-e", "process.exit(3)"]).status).toBe(3);
  });

  it("refuses to run nothing", () => {
    expect(run([]).status).toBe(64);
  });
});

describe("package.json scripts", () => {
  it("every playground script that starts the site or a CLI goes through the runner", () => {
    const unmarked = [];
    for (const [name, script] of Object.entries(scriptsOf("apps/playground/package.json"))) {
      for (const command of commandsOf(script)) {
        if (launches(command)) unmarked.push(`${name}: ${command}`);
        else if (command.startsWith(RUNNER) && !launches(command.slice(RUNNER.length))) {
          unmarked.push(`${name}: runs nothing that needs the runner: ${command}`);
        }
      }
    }
    expect(unmarked).toEqual([]);
  });

  it("the playground scripts this covers are the ones that run Nextly", () => {
    const viaRunner = Object.entries(scriptsOf("apps/playground/package.json"))
      .filter(([, script]) => script.includes("as-test-project.mjs"))
      .map(([name]) => name)
      .sort();
    expect(viaRunner).toEqual(
      ["build", "ci", "db:seed", "db:seed:dev-user", "dev", "dev:reset", "nextly", "plugins:install", "start", "upgrade-gate:record"]
    );
  });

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
 * Each passes the mark through `withTestProject`, or switches usage data off.
 */
const LAUNCHERS = {
  "scripts/as-test-project.mjs": "marks", // the playground's package.json scripts
  "scripts/dev-playground.mjs": "marks", // the seed and `next dev`
  "scripts/visual-check/server.mjs": "marks", // the playground's production server
  "scripts/check-scaffold-cli-scripts.mjs": "marks", // `nextly help <command>`
  "scripts/consumer-types.mjs": "marks", // the packed create-nextly-app
  "scripts/check-cli-startup.mjs": "off", // times the built CLI with usage data off
};

/** Scripts the tripwire below matches that start neither: why, for each. */
const NOT_LAUNCHERS = {
  "scripts/check-agent-contract.mjs": "names create-nextly-app's templates; runs git only",
  "scripts/check-comment-convention.mjs": "reads files under apps/playground; runs git only",
  "scripts/check-docs-claims.mjs": "mentions create-nextly-app in a comment; runs git only",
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

describe("launchers under scripts/", () => {
  it.each(Object.entries(LAUNCHERS))("%s passes the mark or turns usage data off", (file, how) => {
    const source = read(file);
    if (how === "marks") {
      expect(source).toMatch(/import \{ withTestProject \} from "\.{1,2}\/(?:\.\.\/)?usage-data-test-project\.mjs";/);
      expect(source).toMatch(/withTestProject\(/);
    } else {
      expect(source).toMatch(/NEXTLY_TELEMETRY_DISABLED: "1"/);
    }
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
