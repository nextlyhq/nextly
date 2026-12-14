/**
 * Changing one's own password through the auth route, when the change is
 * refused.
 *
 * A signed-in person sends their current password and a new one. A wrong
 * current password, or a new one that breaks the password rule, is refused
 * with the route's own code, and nothing changes: the stored password, the
 * account's sessions and the browser's cookies all stay as they were, and the
 * old password still signs in. The admin's account page tells the two
 * refusals apart by their messages, so this file pins both on the wire. A
 * change that is accepted, the positive control, does change the password and
 * end every session, so the refusals are seen not to reach that write.
 *
 * Driven through the router and the real deps-bridge against the database, as
 * a request from the admin arrives.
 */

// The handlers sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET = "test-secret-must-be-at-least-32-characters-long!!";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database/index";
import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { buildAuthRouterDeps } from "../deps-bridge";
import { routeAuthRequest } from "../router";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const ORIGIN = "http://localhost:3000";
const AUTH = `${ORIGIN}/admin/api/auth`;
const EMAIL = "keeper@example.com";
const PASSWORD = "Str0ng-P@ssw0rd!";
const NEW_PASSWORD = "a-new-long-passphrase";

interface Db {
  select: (fields?: unknown) => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Array<Record<string, unknown>>>;
    };
  };
}

describe.each(getConfiguredTestDialects())(
  "changing one's own password, refused (%s)",
  (dialect: TestDialect) => {
    async function signedUp(): Promise<{
      userId: string;
      db: Db;
      deps: ReturnType<typeof buildAuthRouterDeps>;
    }> {
      current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      if (dialect === "sqlite") {
        for (const statement of generateSqliteCoreTableStatements()) {
          await current.adapter.executeQuery(statement);
        }
      }
      const created = await new ServiceContainer(
        current.adapter
      ).users.createLocalUser({
        email: EMAIL,
        name: "Keeper",
        password: PASSWORD,
        isActive: true,
        emailVerification: "admin-vouched",
      });
      return {
        userId: String(created.id),
        db: current.adapter.getDrizzle() as unknown as Db,
        deps: buildAuthRouterDeps(
          current.getService as unknown as (name: string) => unknown
        ),
      };
    }

    /** A request as the admin sends it, with the CSRF cookie and token. */
    function request(
      method: "POST" | "PATCH",
      path: string,
      cookies: string,
      body: object
    ): Request {
      return new Request(`${AUTH}/${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          cookie: ["nextly_csrf=tok", cookies].filter(Boolean).join("; "),
          "x-csrf-token": "tok",
        },
        body: JSON.stringify(body),
      });
    }

    /** Sign in with `password`; the session's cookies, or the refusal. */
    async function signIn(
      deps: ReturnType<typeof buildAuthRouterDeps>,
      password: string
    ): Promise<{ status: number; cookies: string }> {
      const res = await routeAuthRequest(
        request("POST", "login", "", { email: EMAIL, password }),
        "login",
        deps
      );
      if (!res) throw new Error("the router did not answer the sign-in");
      const cookies = res.headers
        .getSetCookie()
        .filter(c => !c.includes("Max-Age=0"))
        .map(c => c.split(";")[0])
        .filter(
          c =>
            c.startsWith("nextly_session=") || c.startsWith("nextly_refresh=")
        )
        .join("; ");
      return { status: res.status, cookies };
    }

    async function changePassword(
      deps: ReturnType<typeof buildAuthRouterDeps>,
      cookies: string,
      body: { currentPassword: string; newPassword: string }
    ): Promise<Response> {
      const res = await routeAuthRequest(
        request("PATCH", "change-password", cookies, body),
        "change-password",
        deps
      );
      if (!res) throw new Error("the router did not answer the change");
      return res;
    }

    async function storedHash(db: Db, userId: string): Promise<string> {
      const { users } = getDialectTables();
      const [row] = await db
        .select({ hash: users.passwordHash })
        .from(users)
        .where(eq(users.id, userId));
      return String(row.hash);
    }

    /** The account's sessions, by their refresh rows' ids. */
    async function sessionIds(db: Db, userId: string): Promise<string[]> {
      const { refreshTokens } = getDialectTables();
      const rows = await db
        .select({ id: refreshTokens.id })
        .from(refreshTokens)
        .where(eq(refreshTokens.userId, userId));
      return rows.map(row => String(row.id)).sort();
    }

    /**
     * Whose session `cookies` carry, as the session route reads it, or null
     * when the route refuses the session as signed out.
     */
    async function signedInAs(
      deps: ReturnType<typeof buildAuthRouterDeps>,
      cookies: string
    ): Promise<string | null> {
      const res = await routeAuthRequest(
        new Request(`${AUTH}/session`, {
          method: "GET",
          headers: { Origin: ORIGIN, cookie: cookies },
        }),
        "session",
        deps
      );
      if (!res) throw new Error("the router did not answer the session read");
      // Signed out is the route's own refusal of the session, and only that:
      // any other answer, a server error included, fails the test rather
      // than reading as a session that ended.
      if (res.status === 401) {
        const refusal = (await res.json()) as { error?: { code?: string } };
        expect(refusal.error?.code).toBe("AUTH_REQUIRED");
        return null;
      }
      expect(res.status).toBe(200);
      const body = (await res.json()) as { user?: { email?: string } | null };
      return body.user?.email ?? null;
    }

    it.each([
      {
        refused: "a wrong current password",
        body: {
          currentPassword: "not-the-password",
          newPassword: NEW_PASSWORD,
        },
        message: "Invalid email or password.",
      },
      {
        refused: "a new password that breaks the rule",
        body: { currentPassword: PASSWORD, newPassword: "short" },
        message: "Validation failed.",
      },
    ])(
      "$refused is refused, and nothing changes",
      async ({ body, message }) => {
        const { userId, db, deps } = await signedUp();
        const session = await signIn(deps, PASSWORD);
        expect(session.status).toBe(200);
        const hashBefore = await storedHash(db, userId);
        const sessionsBefore = await sessionIds(db, userId);
        expect(sessionsBefore).toHaveLength(1);

        const res = await changePassword(deps, session.cookies, body);

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({
          error: { code: "PASSWORD_CHANGE_FAILED", message },
        });
        // No cookie is cleared, so this browser stays signed in.
        expect(res.headers.getSetCookie()).toEqual([]);
        expect(await storedHash(db, userId)).toBe(hashBefore);
        // The same session, not one ended and another made in its place.
        expect(await sessionIds(db, userId)).toEqual(sessionsBefore);
        expect((await signIn(deps, PASSWORD)).status).toBe(200);
      }
    );

    it("an accepted change does change the password and end every session", async () => {
      const { userId, db, deps } = await signedUp();
      const session = await signIn(deps, PASSWORD);
      // A second browser, whose session is seen to work before the change.
      const other = await signIn(deps, PASSWORD);
      expect(other.status).toBe(200);
      expect(await signedInAs(deps, other.cookies)).toBe(EMAIL);
      expect(await sessionIds(db, userId)).toHaveLength(2);
      const hashBefore = await storedHash(db, userId);

      const res = await changePassword(deps, session.cookies, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });

      expect(res.status).toBe(200);
      expect(await storedHash(db, userId)).not.toBe(hashBefore);
      expect(await sessionIds(db, userId)).toEqual([]);
      expect(await signedInAs(deps, other.cookies)).toBeNull();
      expect((await signIn(deps, PASSWORD)).status).not.toBe(200);
      expect((await signIn(deps, NEW_PASSWORD)).status).toBe(200);
    });
  }
);
