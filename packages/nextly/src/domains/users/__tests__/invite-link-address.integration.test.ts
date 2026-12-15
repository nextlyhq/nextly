/**
 * An invite link names only an address the site has said is its own, and an
 * invite on a site with no such address still creates the account.
 *
 * With no fixed app address, the set-password link handed back for an invite
 * is built from the address the request came in on, when the site has said
 * it is its own. When it has not, the account is still created and the link
 * comes back as a path alone, with a notice naming the setting to add: the
 * admin completes it with the address it is open on. A forged `Host` or
 * `X-Forwarded-Host` never shapes the link, and no email is queued for it.
 *
 * Tokens are never printed: links are checked by shape, as booleans.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDialectTables } from "../../../database/index";
import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { runWithRequestScope } from "../../../hooks/request-scope";
import { runPostInitTasks } from "../../../init/post-init-tasks";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { EMAIL_QUEUE_TABLE } from "../../../schemas/email-queue/table-name";
import { ServiceContainer } from "../../../services/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import { defineEmailProvider } from "../../email/provider-definition";

interface TestDb {
  select: () => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

const INVITED = "invited-by-address@example.com";

/** A path-only accept-invite link: the path and a token, no address. */
const PATH_ONLY = /^\/admin\/accept-invite\?token=[0-9a-f]{64}$/;

/** The notice an invite with a path-only link carries. */
const NOTICE = /Set NEXT_PUBLIC_APP_URL/;

let current: TestNextly | undefined;

/** Every message the capturing provider was handed. */
let sent = 0;

/** A provider that accepts and counts every message. */
const mailer = definePlugin({
  name: "invite-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    emailProviders: [
      defineEmailProvider<Record<string, never>>({
        type: "capturing-invite-mailer",
        label: "Capturing Invite Mailer",
        configFields: [],
        parseConfig: () => ({}),
        createAdapter: () => ({
          send: async () => {
            sent += 1;
            return { success: true, messageId: "captured" };
          },
        }),
      }),
    ],
  },
} as never);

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
  sent = 0;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect,
  options: { withEmail?: boolean } = {}
): Promise<TestNextly> {
  const plugins = options.withEmail ? [mailer] : [];
  current = await createTestNextly(
    dialect === "sqlite" ? { plugins } : { dialect, plugins }
  );
  if (dialect === "sqlite") {
    // The SQLite runtime auto-sync does not create the core auth tables.
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
  }
  if (options.withEmail) {
    await runPostInitTasks();
    await current.nextly.emailProviders.create({
      data: {
        name: "Capturing",
        type: "capturing-invite-mailer",
        fromEmail: "from@example.com",
        configuration: {},
        isDefault: true,
      },
    });
  }
  return current;
}

/** An admin's request, sent to `host`, with any other headers given. */
function sentTo(host: string, headers: Record<string, string> = {}): Request {
  return new Request("http://internal:3000/admin/api/users", {
    method: "POST",
    headers: { host, ...headers },
  });
}

/** Invite `INVITED` while handling `request`. */
function inviteDuring(t: TestNextly, request: Request) {
  return runWithRequestScope(request, () =>
    new ServiceContainer(t.adapter).users.createLocalUser({
      email: INVITED,
      name: "Invited",
      emailVerification: "admin-vouched",
    })
  );
}

/** Invite `INVITED` while handling a request sent to `host`. */
function inviteAt(t: TestNextly, host: string) {
  return inviteDuring(t, sentTo(host));
}

/** Whether an account exists for `email`. */
async function accountExists(t: TestNextly, email: string): Promise<boolean> {
  const db = t.adapter.getDrizzle() as unknown as TestDb;
  const { users } = getDialectTables();
  const rows = await db.select().from(users).where(eq(users.email, email));
  return rows.length > 0;
}

/** How many emails are queued or recorded as sent. */
async function emailRows(t: TestNextly): Promise<number> {
  const queued = await t.adapter.select(EMAIL_QUEUE_TABLE);
  const delivered = await t.adapter.select("email_deliveries");
  return queued.length + delivered.length;
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("in development, links to the port the admin's request came in on", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const t = await boot(dialect);

    const created = await inviteAt(t, "localhost:3001");

    expect(created.invite?.link).toMatch(/^http:\/\/localhost:3001\//);
    expect(created.invite?.notice).toBeUndefined();
  });

  it("on an unknown address, creates the account and hands back a path-only link", async () => {
    const t = await boot(dialect);

    const created = await inviteAt(t, "evil.com");

    expect(PATH_ONLY.test(created.invite?.link ?? "")).toBe(true);
    expect(created.invite?.notice).toMatch(NOTICE);
    expect(await accountExists(t, INVITED)).toBe(true);
  });

  it("in production on this machine's address, creates the account with a path-only link", async () => {
    const t = await boot(dialect);
    // After boot: the boot validates the environment once, and production
    // asks for settings this test has no use for.
    vi.stubEnv("NODE_ENV", "production");

    const created = await inviteAt(t, "127.0.0.1:3006");

    expect(PATH_ONLY.test(created.invite?.link ?? "")).toBe(true);
    expect(await accountExists(t, INVITED)).toBe(true);
  });

  it("never puts a forged Host or X-Forwarded-Host in the link", async () => {
    const t = await boot(dialect);

    const created = await inviteDuring(
      t,
      sentTo("evil.com", {
        "x-forwarded-host": "forged.example",
        "x-forwarded-proto": "https",
      })
    );

    const link = created.invite?.link ?? "";
    expect(PATH_ONLY.test(link)).toBe(true);
    expect(link.includes("evil.com")).toBe(false);
    expect(link.includes("forged.example")).toBe(false);
  });

  it("queues and sends no email for a path-only invite, with a provider configured", async () => {
    const t = await boot(dialect, { withEmail: true });
    const before = await emailRows(t);

    const created = await inviteAt(t, "evil.com");

    expect(PATH_ONLY.test(created.invite?.link ?? "")).toBe(true);
    expect(created.invite?.notice).toMatch(/No invite email was sent/);
    expect(await emailRows(t)).toBe(before);
    expect(sent).toBe(0);

    // The instruments see a real send: an email the site does send is
    // handed to the provider and recorded, so the counts above are not
    // zero for want of a provider or a table.
    await t.nextly.email.send({
      to: INVITED,
      subject: "Hello",
      html: "<p>hi</p>",
    });
    expect(sent).toBe(1);
    expect(await emailRows(t)).toBeGreaterThan(before);
  });

  it("uses NEXT_PUBLIC_APP_URL when set, whatever Host or X-Forwarded-Host came in", async () => {
    setAppUrl("https://cms.example.com");
    const t = await boot(dialect);

    const created = await inviteDuring(
      t,
      sentTo("evil.com", { "x-forwarded-host": "forged.example" })
    );

    const link = created.invite?.link ?? "";
    expect(
      link.startsWith("https://cms.example.com/admin/accept-invite?token=")
    ).toBe(true);
    expect(link.includes("evil.com")).toBe(false);
    expect(link.includes("forged.example")).toBe(false);
    expect(created.invite?.notice).toBeUndefined();
  });
});
