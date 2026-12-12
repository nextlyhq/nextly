/**
 * The site's usage-data switch when its first administrator is made headless:
 * `nextly users create --role admin` in a process of its own, standard input
 * closed, the password in `NEXTLY_ADMIN_PASSWORD`, on every configured dialect.
 *
 * - The installer's "no", written into the project's `.env`, stores the
 *   switch off and says so in one line.
 * - The machine's saved "off" (as `nextly telemetry disable` or the
 *   installer's `--no-telemetry` saves it) does the same.
 * - `CI=1` alone is not a person's "no": the switch is stored on, and the line
 *   says so and how to turn it off.
 * - With nobody's "no", the same.
 *
 * Each run has a machine of its own (its own home folder), so only the case
 * that says so has said no there, and nothing reads or writes the settings of
 * the machine running the tests. What is stored is read from the database
 * after the command exits; the starting choice records no activity row.
 */

// The command signs with `env.NEXTLY_SECRET`: set before any module reads env, and inherited by
// the command's own process.
process.env.NEXTLY_SECRET = "test-secret-must-be-at-least-32-characters-long!!";

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import type { MetaService } from "../../../domains/meta/services/meta-service";
import { USAGE_META_KEYS } from "../../../domains/usage-data/keys";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

const PASSWORD = "A-long-test-password-1";
const EMAIL = "sara@example.com";
const CREATED = `✓ Created the first administrator. Sign in as ${EMAIL}.`;
const USAGE_ON =
  "ℹ Usage data is on for this site. Turn it off in Settings › General › Usage data, or set NEXTLY_TELEMETRY_DISABLED=1 on the server.";
const USAGE_OFF =
  "ℹ Usage data is off for this site, as you chose. Turn it on in Settings › General › Usage data.";

let project = "";
let home = "";
let t: TestNextly | undefined;
let previousUrl: string | undefined;
let previousDialect: string | undefined;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-users-create-usage-"));
  home = mkdtempSync(join(tmpdir(), "nextly-users-create-home-"));
  writeFileSync(
    join(project, "nextly.config.ts"),
    'export default { collections: [], db: { migrationsDir: "./migrations" } };\n'
  );
  previousUrl = process.env.DATABASE_URL;
  previousDialect = process.env.DB_DIALECT;
});

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  _resetEnvCache();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The variables that point a process at a home folder, and so at its machine's settings. */
function homeEnv(folder: string): Record<string, string> {
  return {
    HOME: folder,
    XDG_CONFIG_HOME: join(folder, ".config"),
    APPDATA: join(folder, "AppData"),
  };
}

/** An empty site on a database the command's own process reaches: the one `DATABASE_URL` names. */
async function emptySite(dialect: TestDialect): Promise<TestNextly> {
  if (dialect === "sqlite") {
    const url = `file:${join(project, "site.db")}`;
    process.env.DB_DIALECT = "sqlite";
    process.env.DATABASE_URL = url;
    _resetEnvCache();
    t = await createTestNextly({
      adapter: await createAdapter({ type: "sqlite", url } as Parameters<
        typeof createAdapter
      >[0]),
    });
  } else {
    // Points DATABASE_URL at a database of its own for this test.
    t = await createTestNextly({ dialect });
  }
  return t;
}

/**
 * Saves "off" on the run's machine, as `nextly telemetry disable` does: through the usage-data
 * package, in a process of its own whose home is the run's, since the package finds the
 * settings folder from the home its process started with. This process's own home, the
 * machine running the tests, is never touched.
 */
function machineSaysNo(): void {
  const telemetry = import.meta.resolve("@nextlyhq/telemetry");
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { saveMachineUsageOff } = await import(${JSON.stringify(telemetry)}); saveMachineUsageOff();`,
    ],
    { env: { ...process.env, ...homeEnv(home) }, stdio: "pipe" }
  );
  // The control: the setting was saved under the run's home, so the command reads it there.
  expect(readdirSync(home, { recursive: true }).map(String)).toContainEqual(
    expect.stringMatching(/nextly-nodejs/)
  );
}

/**
 * `nextly users create --role admin` in the project, standard input closed, on the run's own
 * machine, with nobody's "no" and no CI but what `env` gives.
 */
function createAdmin(env: Record<string, string | undefined> = {}) {
  return runNextly(
    ["users", "create", "--role", "admin", "--email", EMAIL],
    project,
    {
      DATABASE_URL: process.env.DATABASE_URL,
      DB_DIALECT: process.env.DB_DIALECT,
      NEXTLY_ADMIN_PASSWORD: PASSWORD,
      ...homeEnv(home),
      CI: undefined,
      DO_NOT_TRACK: undefined,
      NEXTLY_TELEMETRY_DISABLED: undefined,
      NEXTLY_USAGE_DATA_START: undefined,
      // With no CI, the command's own usage data is on: its request goes to
      // the ingest preload's offline receiver, refused there, never sent.
      NEXTLY_TEST_USAGE_RECEIVER: "offline",
      ...env,
    },
    NEXTLY_RUN_TIMEOUT,
    "closed"
  );
}

/** Standard output's lines, without colour codes, the blank ones left out. */
function stdoutLines(stdout: string): string[] {
  return stripVTControlCharacters(stdout)
    .split("\n")
    .filter(line => line.trim() !== "");
}

/** The stored switch, as the database holds it once the command has exited. */
async function storedSwitch(n: TestNextly): Promise<unknown> {
  const meta = n.getService("metaService") as MetaService;
  const entry = await meta.getEntry(USAGE_META_KEYS.enabled);
  return entry.present ? entry.value : undefined;
}

/** The switch's activity rows. */
async function usageActivity(n: TestNextly): Promise<unknown[]> {
  const rows = await n.adapter.select<{ entryId: string | null }>(
    "activity_log"
  );
  return rows.filter(row => row.entryId === "usage-data");
}

describe.each(getConfiguredTestDialects())(
  "nextly users create, headless: the site's usage data (%s)",
  (dialect: TestDialect) => {
    /**
     * Runs the command and holds it to one outcome: the account and the usage-data line on
     * standard output, and the switch stored as `enabled`, as made headless, by no one.
     */
    async function expectSwitch(
      enabled: boolean,
      env: Record<string, string | undefined> = {}
    ): Promise<void> {
      const n = await emptySite(dialect);
      // The control: before the command, the site has no stored switch.
      expect(await storedSwitch(n)).toBeUndefined();
      const run = await createAdmin(env);
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(0);
      expect(stdoutLines(run.stdout), output).toEqual([
        CREATED,
        enabled ? USAGE_ON : USAGE_OFF,
      ]);
      expect(await storedSwitch(n)).toEqual({
        changeId: expect.any(String),
        enabled,
        changedAt: expect.any(String),
        changedBy: null,
        via: "first-admin-headless",
      });
      expect(await usageActivity(n)).toEqual([]);
    }

    it(
      "stores the switch off where the installer wrote the person's no into the project",
      async () => {
        writeFileSync(join(project, ".env"), "NEXTLY_USAGE_DATA_START=off\n");
        await expectSwitch(false);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "stores the switch off where the machine's saved setting is off",
      async () => {
        machineSaysNo();
        await expectSwitch(false);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "stores the switch on where only CI is off",
      async () => {
        await expectSwitch(true, { CI: "1" });
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "stores the switch on where nobody said no",
      async () => {
        await expectSwitch(true);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );
  }
);
