/**
 * Database settings that name two different databases are refused before anything opens: with
 * `DB_DIALECT=sqlite` and a PostgreSQL address in `DATABASE_URL`, the SQLite driver would take
 * the address for a file's name and create it; with a server's dialect and a SQLite file, the
 * server's driver would be handed a path. Every command that reaches a database refuses such
 * settings with exit 2 and `DATABASE_SETTINGS_DISAGREE`, naming both settings and never the URL.
 *
 * What would separate the refusal from a plausible broken one:
 * - one command refusing while another opens the database: two commands are run here, the one
 *   the refusal was found on and `migrate:status`;
 * - a refusal after the SQLite driver has already made its file: the project folder is compared
 *   before and after, and the file the driver would have made is named;
 * - settings that agree, a SQLite path holding `@` or `?` among them, refused too.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { folderSnapshot } from "./helpers/folder-snapshot";
import { NEXTLY_RUN_TIMEOUT, runNextly } from "./helpers/run-nextly";

const SERVER_URL = "postgres://u:p@db.example.invalid:5432/x";

let project = "";
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-settings-disagree-"));
  writeFileSync(
    join(project, "nextly.config.ts"),
    'export default { collections: [], db: { migrationsDir: "./migrations" } };\n'
  );
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** `nextly <args>` in the project with these settings, standard input closed. */
function nextly(args: string[], settings: Record<string, string>) {
  return runNextly(
    args,
    project,
    {
      NEXTLY_ADMIN_PASSWORD: "A-long-test-password-1",
      CI: undefined,
      ...settings,
    },
    NEXTLY_RUN_TIMEOUT,
    "closed"
  );
}

describe("settings whose DB_DIALECT and DATABASE_URL name different databases", () => {
  it.each([
    [["users", "create", "--role", "admin", "--email", "sara@example.com"]],
    [["migrate:status"]],
  ])(
    "%j refuses with 2 under DB_DIALECT=sqlite and a PostgreSQL address, creating no file",
    async args => {
      const before = folderSnapshot(project);
      const run = await nextly(args, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: SERVER_URL,
      });
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(2);
      expect(output).toContain("(DATABASE_SETTINGS_DISAGREE)");
      expect(output).toContain(
        "`DB_DIALECT` is `sqlite`, and `DATABASE_URL` is a PostgreSQL address."
      );
      expect(output).toContain("set `DB_DIALECT=postgresql`");
      // The address is never repeated: it carries a password.
      expect(output).not.toContain("u:p@");
      // The SQLite driver opens the text after `file:` as a path, so it would have made this.
      expect(existsSync(join(project, "postgres:"))).toBe(false);
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "gives `--json` its document: the refusal on standard output, as JSON, and exit 2",
    async () => {
      const run = await nextly(["migrate:status", "--json"], {
        DB_DIALECT: "sqlite",
        DATABASE_URL: SERVER_URL,
      });
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(2);
      // Standard output is one document a caller can parse, and it says what to fix.
      const document = JSON.parse(run.stdout) as { error?: unknown };
      expect(String(document.error)).toContain(
        "`DB_DIALECT` is `sqlite`, and `DATABASE_URL` is a PostgreSQL address."
      );
      expect(output).not.toContain("u:p@");
      expect(existsSync(join(project, "postgres:"))).toBe(false);
    },
    NEXTLY_RUN_TIMEOUT
  );

  // A deploy reads `migrate:status --check` by its exit code: 2 says the database is out of step,
  // and settings that name two databases leave it nothing to compare, so it could not tell.
  it.each([
    [["migrate:status", "--check"]],
    [["migrate:status", "--check", "--json"]],
  ])(
    "%j could not tell: exit 1, with the same refusal, creating no file",
    async args => {
      const before = folderSnapshot(project);
      const run = await nextly(args, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: SERVER_URL,
      });
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(1);
      expect(output).toContain(
        "`DB_DIALECT` is `sqlite`, and `DATABASE_URL` is a PostgreSQL address."
      );
      expect(output).not.toContain("u:p@");
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "migrate:check reads no database: such settings never end it with a finding's 2",
    async () => {
      const run = await nextly(["migrate:check"], {
        DB_DIALECT: "sqlite",
        DATABASE_URL: SERVER_URL,
      });
      const output = `${run.stdout}\n${run.stderr}`;
      // A run ended by a signal has no code, which is not 2 either.
      expect(run.status, output).not.toBeNull();
      expect(run.status, output).not.toBe(2);
      // Nor does it refuse them under another code: it goes on to its own checks.
      expect(output).not.toContain("DATABASE_SETTINGS_DISAGREE");
      expect(output).not.toContain("`DB_DIALECT` is `sqlite`");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "refuses a SQLite file under a server's dialect with 2, naming both settings",
    async () => {
      const before = folderSnapshot(project);
      const run = await nextly(["migrate:status"], {
        DB_DIALECT: "postgresql",
        DATABASE_URL: "file:./data/nextly.db",
      });
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(2);
      expect(output).toContain("(DATABASE_SETTINGS_DISAGREE)");
      expect(output).toContain(
        "`DB_DIALECT` is `postgresql`, and `DATABASE_URL` is a SQLite address."
      );
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "leaves agreeing settings alone, a SQLite path holding @ and ? among them",
    async () => {
      const run = await nextly(
        [
          "users",
          "create",
          "--dry-run",
          "--role",
          "admin",
          "--email",
          "sara@example.com",
        ],
        {
          DB_DIALECT: "sqlite",
          DATABASE_URL: "file:./data/a@b.db?mode=ro",
        }
      );
      const output = `${run.stdout}\n${run.stderr}`;
      expect(output).not.toContain("DATABASE_SETTINGS_DISAGREE");
      // The run names its database and goes on to its own work: a dry run ends 0 on a file that
      // is not there yet.
      expect(output).toContain("SQLite");
      expect(run.status, output).toBe(0);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
