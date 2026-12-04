/**
 * An invite link names the address the admin is using, and an invite that
 * cannot have one is refused before its account is written.
 *
 * With no fixed app address, the set-password link handed back for an invite
 * is built from the address the request came in on, when the site has said
 * it is its own. When it has not, the invite is refused with the setting to
 * add, and refused before the insert: an account written first would be left
 * behind with no link to reach it.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDialectTables } from "../../../database/index";
import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { NextlyError } from "../../../errors/nextly-error";
import { runWithRequestScope } from "../../../hooks/request-scope";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { _resetEnvCache } from "../../../shared/lib/env";

interface TestDb {
  select: () => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

const INVITED = "invited-by-address@example.com";

let current: TestNextly | undefined;

/**
 * Sets the fixed app address, or unsets it, and drops the validated
 * environment so the next read sees it. NODE_ENV is stubbed without a reset:
 * the address rule reads it from `process.env` directly.
 */
function setAppUrl(value: string | undefined): void {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", value);
  _resetEnvCache();
}

beforeEach(() => {
  setAppUrl(undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  if (dialect === "sqlite") {
    // The SQLite runtime auto-sync does not create the core auth tables.
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
  }
  return current;
}

/** An admin's request, sent to `host`. */
function sentTo(host: string): Request {
  return new Request("http://internal:3000/admin/api/users", {
    method: "POST",
    headers: { host },
  });
}

/** Invite `INVITED` while handling a request sent to `host`. */
function inviteAt(t: TestNextly, host: string) {
  return runWithRequestScope(sentTo(host), () =>
    new ServiceContainer(t.adapter).users.createLocalUser({
      email: INVITED,
      name: "Invited",
      emailVerification: "admin-vouched",
    })
  );
}

/** Whether an account exists for `email`. */
async function accountExists(t: TestNextly, email: string): Promise<boolean> {
  const db = t.adapter.getDrizzle() as unknown as TestDb;
  const { users } = getDialectTables();
  const rows = await db.select().from(users).where(eq(users.email, email));
  return rows.length > 0;
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("in development, links to the port the admin's request came in on", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const t = await boot(dialect);

    const created = await inviteAt(t, "localhost:3001");

    expect(created.invite?.link).toMatch(/^http:\/\/localhost:3001\//);
  });

  it("refuses an invite on an unknown address before the account is written", async () => {
    const t = await boot(dialect);

    const refused = await inviteAt(t, "evil.com").then(
      () => null,
      (error: unknown) => error
    );

    expect(NextlyError.isCode(refused, "CONFIGURATION_ERROR")).toBe(true);
    expect((refused as NextlyError).publicMessage).toContain(
      "NEXT_PUBLIC_APP_URL=http://evil.com"
    );
    expect(await accountExists(t, INVITED)).toBe(false);
  });

  it("refuses in production for this machine's address, and writes nothing", async () => {
    const t = await boot(dialect);
    // After boot: the boot validates the environment once, and production
    // asks for settings this test has no use for.
    vi.stubEnv("NODE_ENV", "production");

    await expect(inviteAt(t, "127.0.0.1:3006")).rejects.toThrow(
      /NEXT_PUBLIC_APP_URL=http:\/\/127\.0\.0\.1:3006/
    );
    expect(await accountExists(t, INVITED)).toBe(false);
  });

  it("uses NEXT_PUBLIC_APP_URL when set, whatever address the request came in on", async () => {
    setAppUrl("https://cms.example.com");
    const t = await boot(dialect);

    const created = await inviteAt(t, "evil.com");

    expect(created.invite?.link).toMatch(/^https:\/\/cms\.example\.com\//);
  });
});
