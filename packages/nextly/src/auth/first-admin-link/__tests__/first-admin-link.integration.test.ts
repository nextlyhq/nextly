/**
 * A first administrator made without a password, and the one-time sign-in link that sets it, on
 * every configured dialect, through the command's own steps and the site's own route:
 * - the account is made with no password, holds the administrator role, and no password signs
 *   it in;
 * - its link sets the password once and issues no session, so signing in goes through login and
 *   every hook and challenge it runs; the same link is refused after;
 * - a link past its hour is refused, and so is a token of another purpose;
 * - a new link voids the one before;
 * - the route sets a password only for an administrator still without one: a link minted for an
 *   editor holding a temporary password, or for an administrator who has set theirs, is refused
 *   as an invalid link is;
 * - two spends of one link at once: exactly one wins; two requests with it: one sets the password.
 */

// The site signs with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET = "test-secret-must-be-at-least-32-characters-long!!";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createFirstAdministrator,
  firstAdminSetupFor,
  type FirstAdminMeta,
} from "../../../cli/commands/create-admin";
import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { superAdminRoleHeld } from "../../../domains/users/services/last-super-admin";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { UsersService } from "../../../services/users";
import { buildAuthRouterDeps } from "../../handlers/deps-bridge";
import { handleFirstAdminLink } from "../../handlers/first-admin-link";
import { handleLogin } from "../../handlers/login";
import { makeSuperAdmin } from "../../../cli/__tests__/helpers/local-people";
import {
  FIRST_ADMIN_LINK_LIFETIME_MS,
  firstAdminLinkSecrets,
  issueFirstAdminLink,
  spendFirstAdminLink,
} from "../first-admin-link";

const ORIGIN = "http://localhost:3000";
const EMAIL = "sara@example.com";
const PASSWORD = "A-long-test-password-1";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a first administrator's one-time sign-in link (%s)",
  (dialect: TestDialect) => {
    async function emptyInstall(): Promise<TestNextly> {
      current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      if (dialect === "sqlite") {
        for (const statement of generateSqliteCoreTableStatements()) {
          await current.adapter.executeQuery(statement);
        }
      }
      return current;
    }

    const adapterOf = (t: TestNextly) => t.adapter as unknown as DrizzleAdapter;

    /** The command's steps over the harness's adapter, as `nextly users create` runs them. */
    function setupOf(t: TestNextly) {
      return firstAdminSetupFor(
        adapterOf(t),
        t.getService("metaService") as FirstAdminMeta
      );
    }

    /** Made as the command makes it without a password: the account, and its first link. */
    async function passwordlessAdmin(t: TestNextly): Promise<string> {
      const setup = setupOf(t);
      expect(
        await createFirstAdministrator(setup, {
          email: EMAIL,
          name: "sara",
          password: null,
          shareUsageData: true,
        })
      ).toBe("created");
      const userId = await setup.pendingFirstAdmin(EMAIL);
      expect(userId).not.toBeNull();
      return (await setup.issueLink(userId as string)).token;
    }

    function deps(t: TestNextly) {
      return buildAuthRouterDeps(
        t.getService as unknown as (name: string) => unknown
      );
    }

    function redeem(t: TestNextly, token: string): Promise<Response> {
      return handleFirstAdminLink(
        new Request(`${ORIGIN}/admin/api/auth/first-admin-link`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            cookie: "nextly_csrf=tok",
          },
          body: JSON.stringify({
            csrfToken: "tok",
            token,
            newPassword: PASSWORD,
          }),
        }),
        deps(t)
      );
    }

    async function signIn(t: TestNextly, password: string): Promise<number> {
      const res = await handleLogin(
        new Request(`${ORIGIN}/admin/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            cookie: "nextly_csrf=tok",
          },
          body: JSON.stringify({ csrfToken: "tok", email: EMAIL, password }),
        }),
        deps(t)
      );
      return res.status;
    }

    it("makes the administrator with no password, which nothing signs in", async () => {
      const t = await emptyInstall();
      await passwordlessAdmin(t);
      expect(
        await superAdminRoleHeld(
          t.adapter.getDrizzle() as unknown as Parameters<
            typeof superAdminRoleHeld
          >[0],
          getDialectTables()
        )
      ).toBe(true);
      expect(await signIn(t, PASSWORD)).not.toBe(200);
      expect(await signIn(t, "")).not.toBe(200);
    });

    it("sets the password once, with no session, and refuses the same link after", async () => {
      const t = await emptyInstall();
      const token = await passwordlessAdmin(t);

      const first = await redeem(t, token);
      expect(first.status).toBe(200);
      expect(first.headers.getSetCookie().join("\n")).not.toMatch(
        /nextly_session=/
      );
      expect(await signIn(t, PASSWORD)).toBe(200);
      // No longer still to choose a password: the command would print no new link.
      expect(await setupOf(t).pendingFirstAdmin(EMAIL)).toBeNull();

      // Spent in the store itself, not only refused because the account has its password now.
      expect(
        await spendFirstAdminLink(
          firstAdminLinkSecrets({
            adapter: () => adapterOf(t),
            env: process.env,
          }),
          token
        )
      ).toBeNull();

      const again = await redeem(t, token);
      expect(again.status).toBe(401);
      expect(again.headers.getSetCookie().join("\n")).not.toMatch(
        /nextly_session=/
      );
    });

    it("refuses a link past its hour, and a token of another purpose", async () => {
      const t = await emptyInstall();
      await passwordlessAdmin(t);
      const userId = (await setupOf(t).pendingFirstAdmin(EMAIL)) as string;
      // Made an hour and a minute ago, as the clock reads it then: expired a minute ago.
      const earlier = firstAdminLinkSecrets({
        adapter: () => adapterOf(t),
        env: process.env,
        now: () => new Date(Date.now() - FIRST_ADMIN_LINK_LIFETIME_MS - 60_000),
      });
      const expired = await issueFirstAdminLink(earlier, userId);
      expect((await redeem(t, expired.token)).status).toBe(401);

      // A live token of core's for the same account, for another purpose.
      const other = await firstAdminLinkSecrets({
        adapter: () => adapterOf(t),
        env: process.env,
      }).mintToken({
        purpose: "email.change",
        subject: userId,
        expiresInMs: FIRST_ADMIN_LINK_LIFETIME_MS,
      });
      expect((await redeem(t, other.token)).status).toBe(401);
      expect(await signIn(t, PASSWORD)).not.toBe(200);
    });

    it("voids the earlier link when a new one is made", async () => {
      const t = await emptyInstall();
      const lost = await passwordlessAdmin(t);
      const setup = setupOf(t);
      const fresh = await setup.issueLink(
        (await setup.pendingFirstAdmin(EMAIL)) as string
      );
      expect((await redeem(t, lost)).status).toBe(401);
      expect((await redeem(t, fresh.token)).status).toBe(200);
    });

    /** Core's link secrets over the harness's database: what a plugin named `nextly` once reached. */
    const secretsOf = (t: TestNextly) =>
      firstAdminLinkSecrets({ adapter: () => adapterOf(t), env: process.env });

    it("refuses a link minted for an editor holding a temporary password, leaving it unchanged", async () => {
      const t = await emptyInstall();
      await passwordlessAdmin(t);
      const { users } = getDialectTables();
      // An editor an administrator gave a temporary password, which must be changed.
      await (
        t.adapter.getDrizzle() as unknown as {
          insert(table: unknown): {
            values(row: Record<string, unknown>): Promise<unknown>;
          };
        }
      )
        .insert(users)
        .values({
          id: "editor-1",
          email: "editor@example.com",
          name: "Ed",
          passwordHash: "temporary-hash",
          mustChangePassword: true,
          isActive: true,
          emailVerified: new Date(),
        });
      const minted = await issueFirstAdminLink(secretsOf(t), "editor-1");
      expect((await redeem(t, minted.token)).status).toBe(401);
      const [editor] = await (
        t.adapter.getDrizzle() as unknown as {
          select(projection: Record<string, unknown>): {
            from(table: unknown): {
              where(
                condition: unknown
              ): Promise<Array<{ hash: string | null; must: boolean | null }>>;
            };
          };
        }
      )
        .select({ hash: users.passwordHash, must: users.mustChangePassword })
        .from(users)
        .where(eq(users.id, "editor-1"));
      expect(editor).toEqual({ hash: "temporary-hash", must: true });
    });

    it("refuses a link minted for a super-admin holding a temporary password, leaving it unchanged", async () => {
      // Holds the role and must change its password, but has one: only "no password yet" is the
      // link's to set, so a check of the role alone would let this through.
      const t = await emptyInstall();
      await passwordlessAdmin(t);
      const { users } = getDialectTables();
      await (
        t.adapter.getDrizzle() as unknown as {
          insert(table: unknown): {
            values(row: Record<string, unknown>): Promise<unknown>;
          };
        }
      )
        .insert(users)
        .values({
          id: "admin-2",
          email: "second@example.com",
          name: "Second",
          passwordHash: "temporary-hash",
          mustChangePassword: true,
          isActive: true,
          emailVerified: new Date(),
        });
      await makeSuperAdmin(t, "admin-2");
      const minted = await issueFirstAdminLink(secretsOf(t), "admin-2");
      const res = await redeem(t, minted.token);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("AUTH_INVALID_CREDENTIALS");
      const [second] = await (
        t.adapter.getDrizzle() as unknown as {
          select(projection: Record<string, unknown>): {
            from(table: unknown): {
              where(
                condition: unknown
              ): Promise<Array<{ hash: string | null }>>;
            };
          };
        }
      )
        .select({ hash: users.passwordHash })
        .from(users)
        .where(eq(users.id, "admin-2"));
      expect(second).toEqual({ hash: "temporary-hash" });
    });

    it("refuses a new link for an administrator who has set their password", async () => {
      const t = await emptyInstall();
      const token = await passwordlessAdmin(t);
      const userId = (await setupOf(t).pendingFirstAdmin(EMAIL)) as string;
      expect((await redeem(t, token)).status).toBe(200);
      const again = await issueFirstAdminLink(secretsOf(t), userId);
      expect((await redeem(t, again.token)).status).toBe(401);
      expect(await signIn(t, PASSWORD)).toBe(200);
    });

    it("signs in from a rerun's link when the first run's email verification write failed", async () => {
      // The account commits before its address is vouched for; a failure in between must not leave
      // an administrator whose every link sets a password login then refuses as unverified.
      const t = await emptyInstall();
      const vouch = vi
        .spyOn(UsersService.prototype, "updateUser")
        .mockRejectedValueOnce(new Error("the database went away"));
      // The first run, as the command takes its steps: create, find, link.
      const firstRun = async () => {
        const setup = setupOf(t);
        await createFirstAdministrator(setup, {
          email: EMAIL,
          name: "sara",
          password: null,
          shareUsageData: true,
        });
        const userId = await setup.pendingFirstAdmin(EMAIL);
        await setup.issueLink(userId as string);
      };
      await expect(firstRun()).rejects.toThrow("the database went away");
      vouch.mockRestore();

      // The rerun with the same email: a new link for the administrator still without a password.
      const setup = setupOf(t);
      const userId = await setup.pendingFirstAdmin(EMAIL);
      expect(userId).not.toBeNull();
      const link = await setup.issueLink(userId as string);
      expect((await redeem(t, link.token)).status).toBe(200);
      expect(await signIn(t, PASSWORD)).toBe(200);
    });

    it("lets exactly one of two spends of one link at once win", async () => {
      const t = await emptyInstall();
      const token = await passwordlessAdmin(t);
      const spent = await Promise.all([
        spendFirstAdminLink(secretsOf(t), token),
        spendFirstAdminLink(secretsOf(t), token),
      ]);
      expect(spent.filter(userId => userId !== null)).toHaveLength(1);
    });

    it("lets exactly one of two requests with one link set the password", async () => {
      const t = await emptyInstall();
      const token = await passwordlessAdmin(t);
      const statuses = (
        await Promise.all([redeem(t, token), redeem(t, token)])
      ).map(res => res.status);
      expect(statuses.filter(status => status === 200)).toHaveLength(1);
      expect(statuses.filter(status => status === 401)).toHaveLength(1);
    });
  }
);
