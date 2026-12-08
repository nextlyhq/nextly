/**
 * `nextly users create` and its alias `nextly users create-admin`, as the program registers them:
 * - both take `--email`, `--name` and `--dry-run`, `users create` alone `--role`, and neither a
 *   password;
 * - against a live database with no administrator, every spelling, `users:create-admin`
 *   included, refuses with exit 2 before connecting, naming the setup page and its token. The
 *   database here does not exist: a run that tried to connect would end some other way.
 * - `users create` with a role other than admin refuses with exit 2 the same way.
 *
 * What each does on a database on this machine is covered on every dialect in
 * `users-create-headless.integration.test.ts`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";
import { createProgram } from "../../program";

describe("the registered users commands", () => {
  const users = () =>
    createProgram().commands.find(command => command.name() === "users");
  const optionsOf = (name: string) =>
    users()
      ?.commands.find(command => command.name() === name)
      ?.options.map(option => option.long)
      .sort();

  it("registers create, with --role, and its alias create-admin, without; neither takes a password", () => {
    expect(optionsOf("create")).toEqual([
      "--dry-run",
      "--email",
      "--name",
      "--role",
    ]);
    expect(optionsOf("create-admin")).toEqual([
      "--dry-run",
      "--email",
      "--name",
    ]);
  });
});

describe("on a live database", () => {
  let project = "";
  beforeAll(() => {
    project = mkdtempSync(join(tmpdir(), "nextly-users-create-live-"));
    writeFileSync(join(project, "nextly.config.ts"), "export default {};\n");
  });
  afterAll(() => {
    rmSync(project, { recursive: true, force: true });
  });

  const nextly = (args: string[]) =>
    runNextly(
      args,
      project,
      {
        DATABASE_URL: "postgres://db.example.invalid:5432/x",
        DB_DIALECT: "postgresql",
        NEXTLY_ADMIN_PASSWORD: "A-long-test-password-1",
        CI: undefined,
      },
      NEXTLY_RUN_TIMEOUT,
      "closed"
    );

  it.each([
    [["users", "create", "--role", "admin"]],
    [["users", "create-admin"]],
    [["users:create-admin"]],
  ])(
    "%j refuses with 2 before connecting, naming the setup page and its token",
    async spelling => {
      const run = await nextly([...spelling, "--email", "sara@example.com"]);
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(2);
      expect(output).toContain("(ADMIN_LIVE_DATABASE)");
      expect(output).toContain("db.example.invalid:5432/x · PostgreSQL");
      expect(output).toContain("/admin/setup");
      expect(output).toContain("nextly setup-token");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "refuses a role other than admin with 2",
    async () => {
      const run = await nextly([
        "users",
        "create",
        "--role",
        "editor",
        "--email",
        "sara@example.com",
      ]);
      const output = `${run.stdout}\n${run.stderr}`;
      expect(run.status, output).toBe(2);
      expect(output).toContain("(USER_ROLE_UNSUPPORTED)");
    },
    NEXTLY_RUN_TIMEOUT
  );
});
