/**
 * `NEXTLY_SITE` is read from the process environment alone: set only in the project's `.env`, it
 * names no site, and the command works on the local project, the site hearing nothing. Run as a
 * shell runs the command line, in a process of its own, so its environment files are read as they
 * are for a person. `nextly whoami` is the command: it takes a saved site as every command that
 * may run on one does.
 *
 * The control: the same variable exported reaches the site, whose door is shut here (its AI access
 * Off), so the run ends at its discovery document, naming it, and reads no sign-in.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startFixtureSite, type FixtureSite } from "./helpers/fixture-site";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

let project: string;
let home: string;
let site: FixtureSite;

beforeEach(async () => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-site-env-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-site-env-home-")));
  site = await startFixtureSite();
  site.answer = { kind: "status", status: 404 };
  writeFileSync(join(project, "package.json"), "{}\n");
  writeFileSync(
    join(project, "nextly.sites.json"),
    JSON.stringify({ sites: { live: { url: site.url, issuer: site.url } } })
  );
});
afterEach(async () => {
  await site.close();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The environment of a run: the test's own home, no database, and `extra` over it. */
function env(extra: Record<string, string | undefined> = {}) {
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    NEXTLY_SITE: undefined,
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
    ...extra,
  };
}

describe("NEXTLY_SITE", () => {
  it(
    "names no site where it is set only in .env",
    async () => {
      writeFileSync(join(project, ".env"), "NEXTLY_SITE=live\n");
      const run = await runNextly(["whoami"], project, env());
      expect(site.requests).toEqual([]);
      expect(run.stderr).not.toContain("AI access is off");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "names the site where it is exported (the control)",
    async () => {
      const run = await runNextly(
        ["whoami"],
        project,
        env({ NEXTLY_SITE: "live" })
      );
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(
        `AI access is off on ${new URL(site.url).host}: an owner turns it on in Settings › AI › Access.`
      );
      expect(site.requests.map(request => request.path)).toEqual([
        "/admin/api/command/discovery",
      ]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
