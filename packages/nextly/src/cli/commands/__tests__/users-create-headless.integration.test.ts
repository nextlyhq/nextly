/**
 * The first administrator from the terminal, as an agent or a CI job runs it: the CLI in a
 * process of its own, standard input closed, nobody to ask, on every configured dialect.
 * - `nextly users create --role admin --email …` with the password in `NEXTLY_ADMIN_PASSWORD`
 *   makes the first administrator with no question and no name given; the password appears
 *   nowhere in what it prints, even under `--verbose`; that password signs in.
 * - `nextly users create-admin --email …`, the alias, without a password makes the account with
 *   none and prints one link on standard output; the link sets the password and signs in once,
 *   and is refused after.
 * - Without `--verbose`, standard output holds the command's own lines and nothing else, so an
 *   agent reads its result there: no service's debug line. One of them says where the site's
 *   usage data stands: off here, since these runs set `NEXTLY_TELEMETRY_DISABLED`, a person's
 *   "no" (`users-create-usage-data.integration.test.ts` covers each way it starts). And standard error holds no failed
 *   retirement of the stored permission answers: the command lends its connection to the
 *   services its writes go through, as a running site has it registered.
 */

// The site signs with `env.NEXTLY_SECRET`, and the command mints the link under it: set before
// any module reads env, and inherited by the command's own process.
process.env.NEXTLY_SECRET = "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildAuthRouterDeps } from "../../../auth/handlers/deps-bridge";
import { handleFirstAdminLink } from "../../../auth/handlers/first-admin-link";
import { handleLogin } from "../../../auth/handlers/login";
import { getDialectTables } from "../../../database/index";
import { createAdapter } from "../../../database/factory";
import { superAdminRoleHeld } from "../../../domains/users/services/last-super-admin";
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

const ORIGIN = "http://localhost:3000";
const PASSWORD = "A-long-test-password-1";

let project = "";
let t: TestNextly | undefined;
let previousUrl: string | undefined;
let previousDialect: string | undefined;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nextly-users-create-"));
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
});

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

/** `nextly <args>` in the project, standard input closed, as `< /dev/null` gives it. */
function nextly(args: string[], env: Record<string, string | undefined> = {}) {
  return runNextly(
    args,
    project,
    {
      DATABASE_URL: process.env.DATABASE_URL,
      DB_DIALECT: process.env.DB_DIALECT,
      CI: undefined,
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

/** The line saying the site's usage data is off, as the command prints it. */
const USAGE_OFF =
  "ℹ Usage data is off for this site, as you chose. Turn it on in Settings › General › Usage data.";

/** A retirement of the stored permission answers that failed, as the auth log reports one. */
const FAILED_RETIREMENT =
  "Emptying the retired stored permission answers failed";

function deps(n: TestNextly) {
  return buildAuthRouterDeps(
    n.getService as unknown as (name: string) => unknown
  );
}

function post(path: string, body: Record<string, unknown>): Request {
  return new Request(`${ORIGIN}/admin/api/auth/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      cookie: "nextly_csrf=tok",
    },
    body: JSON.stringify({ csrfToken: "tok", ...body }),
  });
}

async function signIn(n: TestNextly, email: string): Promise<number> {
  return (
    await handleLogin(post("login", { email, password: PASSWORD }), deps(n))
  ).status;
}

async function administratorExists(n: TestNextly): Promise<boolean> {
  return superAdminRoleHeld(
    n.adapter.getDrizzle() as unknown as Parameters<
      typeof superAdminRoleHeld
    >[0],
    getDialectTables()
  );
}

describe.each(getConfiguredTestDialects())(
  "nextly users create, headless (%s)",
  (dialect: TestDialect) => {
    it(
      "makes the first administrator from the password variable, asking nothing and printing no password",
      async () => {
        const n = await emptySite(dialect);
        const run = await nextly(
          [
            "users",
            "create",
            "--role",
            "admin",
            "--email",
            "sara@example.com",
            "--verbose",
          ],
          { NEXTLY_ADMIN_PASSWORD: PASSWORD }
        );
        const output = `${run.stdout}\n${run.stderr}`;
        expect(run.status, output).toBe(0);
        expect(output).toContain("sara@example.com");
        expect(output).not.toContain(PASSWORD);
        expect(await administratorExists(n)).toBe(true);
        expect(await signIn(n, "sara@example.com")).toBe(200);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "prints only its own line on standard output, and no failed retirement on standard error",
      async () => {
        const n = await emptySite(dialect);
        const run = await nextly(
          ["users", "create", "--role", "admin", "--email", "sara@example.com"],
          { NEXTLY_ADMIN_PASSWORD: PASSWORD }
        );
        const output = `${run.stdout}\n${run.stderr}`;
        expect(run.status, output).toBe(0);
        expect(stdoutLines(run.stdout)).toEqual([
          "✓ Created the first administrator. Sign in as sara@example.com.",
          USAGE_OFF,
        ]);
        expect(run.stderr).not.toContain(FAILED_RETIREMENT);
        expect(run.stderr).not.toContain("[auth]");
        // The retirement ran where it should: the account it made signs in.
        expect(await signIn(n, "sara@example.com")).toBe(200);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "through the alias, without a password, prints one link that sets it and signs in once",
      async () => {
        const n = await emptySite(dialect);
        const run = await nextly(
          ["users", "create-admin", "--email", "sam@example.com"],
          {
            NEXTLY_ADMIN_PASSWORD: undefined,
          }
        );
        const output = `${run.stdout}\n${run.stderr}`;
        expect(run.status, output).toBe(0);
        // Standard output is the command's four lines: what it did, where usage data stands,
        // how to use the link, and the link, last and printed once.
        const lines = stdoutLines(run.stdout);
        expect(lines.slice(0, 3), output).toEqual([
          "✓ Created the first administrator, sam@example.com, with no password yet.",
          USAGE_OFF,
          expect.stringMatching(
            /^ℹ Start the site, then open this path on the address the site is served on, the one `next dev` or your host shows, before \S+ to set the password, then sign in with it\. It works once\.$/
          ),
        ]);
        expect(lines).toHaveLength(4);
        expect(run.stderr).not.toContain(FAILED_RETIREMENT);
        expect(run.stderr).not.toContain("[auth]");
        // No address is configured, so the link is the path to open on the
        // site, with no guessed host in front of it.
        expect(lines.at(-1)).toMatch(/^\/admin\/reset-password\?/);
        const link = new URL(lines.at(-1) ?? "", "http://site.invalid");
        expect(link.pathname).toBe("/admin/reset-password");
        expect(link.searchParams.get("for")).toBe("first-admin");
        const token = link.searchParams.get("token") ?? "";
        expect(output.split(token)).toHaveLength(2);
        expect(await administratorExists(n)).toBe(true);
        expect(await signIn(n, "sam@example.com")).not.toBe(200);

        const first = await handleFirstAdminLink(
          post("first-admin-link", { token, newPassword: PASSWORD }),
          deps(n)
        );
        expect(first.status).toBe(200);
        expect(await signIn(n, "sam@example.com")).toBe(200);
        const again = await handleFirstAdminLink(
          post("first-admin-link", { token, newPassword: PASSWORD }),
          deps(n)
        );
        expect(again.status).toBe(401);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );
  }
);
