/**
 * The command line on a new SQLite project, run as a shell runs it, from no tables to a person:
 * - before any administrator exists, setup work runs (`nextly migrate`), and a command that works
 *   on the site's data stops with exit 2, naming the admin's setup page and
 *   `nextly users create --role admin`; `nextly whoami` answers that it acts as no one yet, naming
 *   the same two;
 * - once one exists, `nextly whoami` prints `local · <database> · as <name> (<role>)`, the
 *   database named exactly as the run's first line names it;
 * - `nextly whoami --set` keeps the choice in the person's own settings folder and leaves the
 *   project folder exactly as it was, keyed by the project `--cwd` names when it is given.
 *
 * The person's settings folder is a new one: every variable the folder is found from (`HOME`,
 * `XDG_CONFIG_HOME`, `APPDATA`) points into it, so nothing of the machine's own is read or
 * written.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { definedConfigProject } from "./helpers/defined-config-project";
import { folderSnapshot } from "./helpers/folder-snapshot";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

const PASSWORD = "Correct-Horse-Battery-9";

let project: string;
let home: string;

beforeAll(() => {
  project = definedConfigProject("{ collections: [] }");
  home = mkdtempSync(join(tmpdir(), "nextly-whoami-home-"));
});

afterAll(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** `nextly <args>` in the project, on its SQLite file, with the person's own folders in `home`. */
function nextly(args: string[], env: Record<string, string> = {}) {
  return runNextly(args, project, {
    DATABASE_URL: "file:./data/nextly.db",
    DB_DIALECT: undefined,
    NODE_ENV: undefined,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData"),
    ...env,
  });
}

/** Every file under `dir`, by its path. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name));
}

describe("nextly whoami and the setup-only rule on a new SQLite project", () => {
  it(
    "runs setup work before any administrator exists, and refuses the rest with exit 2",
    async () => {
      const migrated = await nextly(["migrate"]);
      expect(migrated.status, migrated.stderr).toBe(0);

      const refused = await nextly(["events", "report"]);
      expect(refused.status, refused.stderr).toBe(2);
      expect(refused.stderr).toContain("FIRST_ADMIN_MISSING");
      expect(refused.stderr).toContain("/admin/setup");
      expect(refused.stderr).toContain("nextly users create --role admin");

      // Whoami runs before the first administrator too: it answers, rather than refuses.
      const whoami = await nextly(["whoami"]);
      expect(whoami.status, whoami.stderr).toBe(2);
      expect(whoami.stdout).toContain(
        "acts as no one yet: there is no administrator"
      );
      expect(whoami.stdout).toContain("nextly users create --role admin");
      expect(whoami.stderr).not.toContain("FIRST_ADMIN_MISSING");
    },
    NEXTLY_RUN_TIMEOUT * 4
  );

  it(
    "names the first administrator once there is one, with the database as the run's line names it",
    async () => {
      const created = await nextly(
        [
          "users:create-admin",
          "--email",
          "ada@example.com",
          "--name",
          "Ada Admin",
        ],
        { NEXTLY_ADMIN_PASSWORD: PASSWORD }
      );
      expect(created.status, created.stderr).toBe(0);

      const whoami = await nextly(["whoami"]);
      expect(whoami.status, whoami.stderr).toBe(0);
      const database = `${join(project, "data", "nextly.db")} · SQLite`;
      expect(
        whoami.stderr.split("\n").filter(line => line.startsWith("●"))
      ).toEqual([
        `● local · ${database} (development; DATABASE_URL from the process environment)`,
      ]);
      expect(whoami.stdout).toBe(
        `local · ${database} · as Ada Admin (Super Admin)\n`
      );
    },
    NEXTLY_RUN_TIMEOUT * 2
  );

  it(
    "keeps a choice in the person's own settings folder, leaving the project as it was",
    async () => {
      const before = folderSnapshot(project);
      const chosen = await nextly(["whoami", "--set", "ADA@example.com"]);
      expect(chosen.status, chosen.stderr).toBe(0);
      expect(folderSnapshot(project)).toEqual(before);

      const kept = filesUnder(home).filter(file =>
        file.includes(`${sep}local-owners${sep}`)
      );
      expect(kept).toHaveLength(1);
      expect(JSON.parse(readFileSync(kept[0] ?? "", "utf8"))).toEqual({
        version: 1,
        key: `${project} · ${join(project, "data", "nextly.db")} · SQLite`,
        userId: expect.any(String),
        email: "ada@example.com",
      });
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "reads the database and keys a choice in the project `--cwd` names, not the folder it was run from",
    async () => {
      const parent = dirname(project);
      const chosen = await runNextly(
        // Both relative, as typed from the parent: `--config` is read against the project.
        [
          "--cwd",
          basename(project),
          "--config",
          "nextly.config.ts",
          "whoami",
          "--set",
          "ada@example.com",
        ],
        parent,
        {
          // Relative, as a project's own `.env` names it: resolved in the project `--cwd` names.
          DATABASE_URL: "file:./data/nextly.db",
          DB_DIALECT: undefined,
          NODE_ENV: undefined,
          HOME: home,
          XDG_CONFIG_HOME: join(home, ".config"),
          APPDATA: join(home, "AppData"),
        }
      );
      expect(chosen.status, chosen.stderr).toBe(0);
      // The run's line names the database it read: the project's, not the parent's.
      expect(
        chosen.stderr.split("\n").filter(line => line.startsWith("●"))
      ).toEqual([
        `● local · ${join(project, "data", "nextly.db")} · SQLite (development; DATABASE_URL from the process environment)`,
      ]);
      const keys = filesUnder(home)
        .filter(file => file.includes(`${sep}local-owners${sep}`))
        .map(
          file =>
            (JSON.parse(readFileSync(file, "utf8")) as { key: string }).key
        );
      // The same choice as the run from inside the project: no second one for the parent folder.
      expect(keys).toEqual([
        `${project} · ${join(project, "data", "nextly.db")} · SQLite`,
      ]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
