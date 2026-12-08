/**
 * The site's "Share anonymous usage data" switch when its first administrator
 * is made headless, end to end, as an agent or a script makes a site:
 * `create-nextly-app <name> --yes`, then `nextly users create --role admin`
 * in the new project with the password in `NEXTLY_ADMIN_PASSWORD` and
 * standard input closed.
 *
 * - With `--no-telemetry`, the person said no: the switch is stored off, and
 *   the command says so in one line.
 * - Without it, nobody said no: the switch is stored on, and the line says
 *   so and how to turn it off.
 * - With `CI=1` only, the installer and the command are off because of CI,
 *   which is not a person's no: the switch is stored on.
 *
 * Both tools are the built ones, run as a person would run them, so what the
 * installer writes into the project and what the command reads meet here.
 * The new project is given the workspace's `nextly` in place of an install,
 * and its own SQLite database is made by `nextly migrate`. Each run has a home
 * of its own, so nothing either tool saves reaches this machine's settings,
 * and neither tool sends: the installer runs with `--no-telemetry`, in CI, or
 * in the usage-data debug mode, which never makes a sender.
 *
 * No page is opened: this is the headless path, so the switch is read from
 * the project's database once the command exits.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect } from "@playwright/test";

import { test } from "./support/test";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);
const INSTALLER = path.join(
  ROOT,
  "packages",
  "create-nextly-app",
  "bin",
  "create-nextly-app.js"
);
const NEXTLY_PACKAGE = path.join(ROOT, "packages", "nextly");
const NEXTLY = path.join(NEXTLY_PACKAGE, "dist", "cli", "nextly.mjs");

const PROJECT = "usage-site";
const EMAIL = "sara@example.com";
const PASSWORD = "Str0ng!Passw0rd#2026";
const USAGE_ON =
  "Usage data is on for this site. Turn it off in Settings › General › Usage data, or set NEXTLY_TELEMETRY_DISABLED=1 on the server.";
const USAGE_OFF =
  "Usage data is off for this site, as you chose. Turn it on in Settings › General › Usage data.";

/**
 * Every variable that says no to usage data, or says the run is in CI: left
 * out of each run, so only what a case gives counts.
 */
const SAYS_NO_OR_CI = [
  "NEXTLY_USAGE_DATA_START",
  "NEXTLY_TELEMETRY_DISABLED",
  "DO_NOT_TRACK",
  "CI",
  "CONTINUOUS_INTEGRATION",
  "GITHUB_ACTIONS",
] as const;

/** A scratch folder holding the run's home and the project the installer makes in it. */
let work = "";
test.beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), "nextly-usage-headless-"));
});
test.afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** The environment of a run on the scratch machine, with `env` over it. */
function machineEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SAYS_NO_OR_CI) delete kept[name];
  // The variables the e2e server is given would name its database here.
  delete kept.DATABASE_URL;
  delete kept.DB_DIALECT;
  const home = path.join(work, "home");
  return {
    ...kept,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    APPDATA: path.join(home, "AppData"),
    ...env,
  };
}

/** Run `command` to its end, standard input closed, and hold it to exit 0. */
function run(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): string {
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 3 * 60 * 1000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.status, output).toBe(0);
  return result.stdout;
}

/**
 * The headless path from the installer to the first administrator: the
 * installer with `installerArgs`, the project's database made, then the
 * first administrator. Answers what the last command printed and the
 * project's `.env`.
 */
function headlessSite(
  installerArgs: readonly string[],
  env: Record<string, string>
): { printed: string; dotEnv: string; project: string } {
  run(
    [
      INSTALLER,
      PROJECT,
      "--yes",
      "--skip-install",
      "--no-git",
      ...installerArgs,
    ],
    work,
    machineEnv(env)
  );
  const project = path.join(work, PROJECT);
  // The workspace's `nextly` stands in for the install `--skip-install` left out, so the
  // project's own configuration loads as it would after `pnpm install`.
  mkdirSync(path.join(project, "node_modules"), { recursive: true });
  symlinkSync(NEXTLY_PACKAGE, path.join(project, "node_modules", "nextly"));
  run([NEXTLY, "migrate"], project, machineEnv(env));
  const printed = run(
    [NEXTLY, "users", "create", "--role", "admin", "--email", EMAIL],
    project,
    machineEnv({ ...env, NEXTLY_ADMIN_PASSWORD: PASSWORD })
  );
  return {
    printed,
    dotEnv: readFileSync(path.join(project, ".env"), "utf8"),
    project,
  };
}

/** The site's stored switch, from the project's own database. */
function storedSwitch(project: string): unknown {
  const db = new DatabaseSync(path.join(project, "data", "nextly.db"));
  try {
    const row = db
      .prepare("SELECT value FROM nextly_meta WHERE key = ?")
      .get("usage.enabled") as { value: string } | undefined;
    return row === undefined ? undefined : JSON.parse(row.value);
  } finally {
    db.close();
  }
}

/** Standard output's lines that speak of usage data. */
function usageLines(printed: string): string[] {
  return printed
    .split("\n")
    .map(line => line.replace(/^\S+\s/, "").trim())
    .filter(line => line.startsWith("Usage data is"));
}

test.describe("the first administrator made headless", () => {
  test.describe.configure({ timeout: 6 * 60 * 1000 });

  test("after create-nextly-app --no-telemetry, the switch is stored off", () => {
    const site = headlessSite(["--no-telemetry"], {});
    // The installer's answer, in the project, where the command reads it.
    expect(site.dotEnv).toMatch(/^NEXTLY_USAGE_DATA_START=off$/m);
    expect(usageLines(site.printed)).toEqual([USAGE_OFF]);
    expect(storedSwitch(site.project)).toMatchObject({
      enabled: false,
      via: "first-admin-headless",
      changedBy: null,
    });
  });

  test("without --no-telemetry, the switch is stored on", () => {
    // The usage-data debug mode: the installer is on, and still sends nothing.
    const site = headlessSite([], { NEXTLY_TELEMETRY_DEBUG: "1" });
    expect(site.dotEnv).not.toMatch(/NEXTLY_USAGE_DATA_START/);
    expect(usageLines(site.printed)).toEqual([USAGE_ON]);
    expect(storedSwitch(site.project)).toMatchObject({
      enabled: true,
      via: "first-admin-headless",
    });
  });

  test("with CI=1 only, the switch is stored on", () => {
    const site = headlessSite([], { CI: "1" });
    // Off in CI is not a person's no: the installer writes none.
    expect(site.dotEnv).not.toMatch(/NEXTLY_USAGE_DATA_START/);
    expect(usageLines(site.printed)).toEqual([USAGE_ON]);
    expect(storedSwitch(site.project)).toMatchObject({
      enabled: true,
      via: "first-admin-headless",
    });
  });
});
