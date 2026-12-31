/**
 * `nextly telemetry status` runs outside any project: in an empty folder, with no configuration
 * and no database setting, as a shell runs it. It is project work, which reaches no site data, so
 * nothing it needs is missing there; the same folder still refuses a command that works on the
 * site's data, which needs both.
 */
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../../../cli/__tests__/helpers/run-nextly";

let folder: string;
let home: string;

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "nextly-no-project-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-no-project-home-")));
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** No database setting, no off rule, and this machine's setting in a folder of the test's own. */
const ENV = {
  DATABASE_URL: undefined,
  DB_DIALECT: undefined,
  NEXTLY_TELEMETRY_DISABLED: undefined,
  DO_NOT_TRACK: undefined,
  NEXTLY_OUTPUT: undefined,
  CI: undefined,
  GITHUB_ACTIONS: undefined,
  HOME: "",
  USERPROFILE: "",
  XDG_CONFIG_HOME: "",
  APPDATA: "",
};

/** `ENV` with the test's own home folder, read once it exists. */
function env(): Record<string, string | undefined> {
  return {
    ...ENV,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
  };
}

describe("project work outside any project", () => {
  it(
    "telemetry status answers in an empty folder, as text and as one document",
    async () => {
      const text = await runNextly(["telemetry", "status"], folder, env());
      expect(text.status, text.stderr).toBe(0);
      expect(text.stdout.trim()).toMatch(/^Telemetry is (on|off)\b/);

      const json = await runNextly(
        ["telemetry", "status", "--json"],
        folder,
        env()
      );
      expect(json.status, json.stderr).toBe(0);
      expect(JSON.parse(json.stdout)).toMatchObject({
        schema: "nextly.telemetry.status/1",
        ok: true,
        target: { door: "local" },
      });
      // It made nothing in the folder: no database file, no settings.
      expect(readdirSync(folder)).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT * 2
  );

  it(
    "the same folder still refuses a command that works on the site's data (the control)",
    async () => {
      const refused = await runNextly(["migrate:status"], folder, env());
      expect(refused.status, refused.stdout + refused.stderr).toBe(1);
      expect(refused.stderr).toContain("DATABASE_URL_MISSING");
      expect(readdirSync(folder)).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
