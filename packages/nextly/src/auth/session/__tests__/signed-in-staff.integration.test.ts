/**
 * A page of the site, outside `/admin`, telling a signed-in staff member, as
 * a browser drives it: sign in through the real handlers, keep the cookies a
 * browser would, and read the page's request with what reaches it.
 *
 * What a page receives is the "staff signed in" marker alone: the session
 * stays on `/admin`. So these hold four things: the page learns who is signed
 * in; the marker is refused everywhere a session is read; the session's own
 * cookies keep their paths; and the marker ends when the sign-in does.
 */

// The handlers sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET = "test-secret-must-be-at-least-32-characters-long!!";

import { decodeJwt } from "jose";
import { afterEach, describe, expect, it } from "vitest";

import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { NextlyError } from "../../../errors/nextly-error";
import { createPluginAuthApi } from "../../plugin-auth-api";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { COOKIE_NAMES } from "../../cookies/cookie-config";
import { requireAuth } from "../../guards/require-auth";
import { CookieJar } from "../../handlers/__tests__/cookie-jar";
import { buildAuthRouterDeps } from "../../handlers/deps-bridge";
import { handleLogin } from "../../handlers/login";
import { handleLogout } from "../../handlers/logout";
import { handleRefresh } from "../../handlers/refresh";
import { handleSession } from "../../handlers/session";
import { isErrorResponse, requireAuthentication } from "../../middleware/index";
import { getSession } from "../get-session";
import { signedInStaffFrom } from "../signed-in-staff";
import { STAFF_MARKER_COOKIE_DEVELOPMENT } from "../staff-marker";

const SECRET = "test-secret-must-be-at-least-32-characters-long!!";
const ORIGIN = "http://localhost:3000";
const AUTH = `${ORIGIN}/admin/api/auth`;
/** A page of the site, outside the admin. */
const PAGE = `${ORIGIN}/members`;
const EMAIL = "staff@example.com";
const PASSWORD = "Str0ng-P@ssw0rd!";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a signed-in staff member, read by a page of the site (%s)",
  (dialect: TestDialect) => {
    async function signedUp() {
      current = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      if (dialect === "sqlite") {
        for (const statement of generateSqliteCoreTableStatements()) {
          await current.adapter.executeQuery(statement);
        }
      }
      // A second, active account, so deactivating the one under test is not
      // refused for leaving the site with no administrator.
      const services = new ServiceContainer(current.adapter);
      await services.users.createLocalUser({
        email: "other@example.com",
        name: "Other",
        password: PASSWORD,
        isActive: true,
        emailVerification: "admin-vouched",
      });
      const created = await services.users.createLocalUser({
        email: EMAIL,
        name: "Staff Member",
        password: PASSWORD,
        isActive: true,
        emailVerification: "admin-vouched",
      });
      const deps = buildAuthRouterDeps(
        current.getService as unknown as (name: string) => unknown
      );
      return { t: current, userId: String(created.id), deps };
    }

    function post(jar: CookieJar, path: string, body: object): Request {
      const url = `${AUTH}/${path}`;
      return new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          cookie: jar.header(url),
        },
        body: JSON.stringify({ csrfToken: "tok", ...body }),
      });
    }

    async function signedIn() {
      const s = await signedUp();
      const jar = new CookieJar();
      jar.set("nextly_csrf", "tok", "/admin");
      const res = await handleLogin(
        post(jar, "login", { email: EMAIL, password: PASSWORD }),
        s.deps
      );
      expect(res.status).toBe(200);
      jar.apply(res);
      return { ...s, jar, res };
    }

    /** The marker a request to `url` carries, as the browser sends it. */
    function markerSentTo(jar: CookieJar, url: string): string | null {
      const sent = jar
        .header(url)
        .split("; ")
        .find(pair => pair.startsWith(`${STAFF_MARKER_COOKIE_DEVELOPMENT}=`));
      return sent === undefined
        ? null
        : decodeURIComponent(sent.slice(sent.indexOf("=") + 1));
    }

    it("tells a page who is signed in, while the session never reaches it", async () => {
      const { jar, userId } = await signedIn();
      // A page outside the admin carries the marker, and none of the session.
      const sentToPage = jar.header(PAGE);
      expect(sentToPage).toContain(`${STAFF_MARKER_COOKIE_DEVELOPMENT}=`);
      expect(sentToPage).not.toContain(`${COOKIE_NAMES.accessToken}=`);
      expect(sentToPage).not.toContain(`${COOKIE_NAMES.refreshToken}=`);

      const staff = await signedInStaffFrom(markerSentTo(jar, PAGE), SECRET);
      expect(staff).toEqual({
        id: userId,
        name: "Staff Member",
        roles: expect.any(Array),
      });
    });

    it("keeps the session's own cookies where they were, and puts the marker on the whole site", async () => {
      const { jar } = await signedIn();
      expect(jar.named(COOKIE_NAMES.accessToken).map(c => c.path)).toEqual([
        "/admin",
      ]);
      expect(jar.named(COOKIE_NAMES.refreshToken).map(c => c.path)).toEqual([
        "/admin/api/auth",
      ]);
      expect(
        jar.named(STAFF_MARKER_COOKIE_DEVELOPMENT).map(c => c.path)
      ).toEqual(["/"]);
    });

    /** Every place a request's session is read, as the session-cutoff file lists them. */
    const PLACES: Record<
      string,
      (
        request: Request,
        deps: ReturnType<typeof buildAuthRouterDeps>
      ) => Promise<boolean>
    > = {
      getSession: async request =>
        (await getSession(request, SECRET)).authenticated,
      requireAuth: request =>
        requireAuth(request, SECRET).then(
          () => true,
          (error: unknown) => {
            if (NextlyError.isCode(error, "AUTH_REQUIRED")) return false;
            throw error;
          }
        ),
      "the API's authentication middleware, which every write passes":
        async request => !isErrorResponse(await requireAuthentication(request)),
      "GET /auth/session": async (request, deps) =>
        (await handleSession(request, deps)).status === 200,
      "ctx.auth.currentUser": async (request, deps) =>
        (await createPluginAuthApi(() => deps).currentUser(request)) !== null,
    };

    function asSessionCookie(token: string): Request {
      return new Request(`${ORIGIN}/admin/api/auth/session`, {
        headers: { cookie: `${COOKIE_NAMES.accessToken}=${token}` },
      });
    }

    function asBearer(token: string): Request {
      return new Request(`${ORIGIN}/admin/api/auth/session`, {
        headers: { authorization: `Bearer ${token}` },
      });
    }

    it.each([
      ["as the session cookie", asSessionCookie],
      ["as a bearer token", asBearer],
    ])(
      "is refused as a session %s, wherever a session is read",
      async (_how, carrying) => {
        const { jar, deps } = await signedIn();
        const marker = markerSentTo(jar, PAGE);
        expect(marker).not.toBeNull();
        const admitted: Record<string, boolean> = {};
        for (const [place, read] of Object.entries(PLACES)) {
          admitted[place] = await read(carrying(String(marker)), deps);
        }
        expect(admitted).toEqual(
          Object.fromEntries(Object.keys(PLACES).map(place => [place, false]))
        );
      }
    );

    it("leaves the session itself admitted at those places, so the refusal above is the marker's", async () => {
      const { jar, deps } = await signedIn();
      const session = jar.named(COOKIE_NAMES.accessToken)[0]?.value;
      expect(session).toBeDefined();
      const admitted: Record<string, boolean> = {};
      for (const [place, read] of Object.entries(PLACES)) {
        admitted[place] = await read(asSessionCookie(String(session)), deps);
      }
      expect(admitted).toEqual(
        Object.fromEntries(Object.keys(PLACES).map(place => [place, true]))
      );
    });

    it("answers no one on the next page read after the staff member signs out", async () => {
      const { jar, deps } = await signedIn();
      const out = await handleLogout(post(jar, "logout", {}), deps);
      jar.apply(out);
      expect(markerSentTo(jar, PAGE)).toBeNull();
      expect(
        await signedInStaffFrom(markerSentTo(jar, PAGE), SECRET)
      ).toBeNull();
    });

    it("answers no one once the account is deactivated", async () => {
      const { jar, t, userId } = await signedIn();
      const marker = markerSentTo(jar, PAGE);
      expect(await signedInStaffFrom(marker, SECRET)).not.toBeNull();
      // On the instance that made the change, at once; elsewhere within the
      // bound sessions already use (`session-cutoff.integration.test.ts`).
      await t.nextly.users.update({ id: userId, data: { isActive: false } });
      expect(await signedInStaffFrom(marker, SECRET)).toBeNull();
    });

    it("answers no one once the account's sessions are ended, while the marker is still held", async () => {
      const { jar, t, userId } = await signedIn();
      const marker = markerSentTo(jar, PAGE);
      expect(await signedInStaffFrom(marker, SECRET)).not.toBeNull();
      // A password an administrator sets ends every session and leaves the
      // account active, and nothing clears this browser's cookie: only the
      // session epoch the marker was signed at can refuse it.
      await t.nextly.users.update({
        id: userId,
        data: { password: "N3w-Str0ng-P@ss!" },
      });
      expect(markerSentTo(jar, PAGE)).toBe(marker);
      expect(await signedInStaffFrom(marker, SECRET)).toBeNull();
    });

    it("is renewed with the access token on refresh, and ends when it does", async () => {
      const { jar, deps } = await signedIn();
      const refreshed = await handleRefresh(post(jar, "refresh", {}), deps);
      expect(refreshed.status).toBe(200);
      jar.apply(refreshed);
      const access = decodeJwt(
        String(jar.named(COOKIE_NAMES.accessToken)[0]?.value)
      );
      const marker = decodeJwt(String(markerSentTo(jar, PAGE)));
      expect(marker.exp).toBe(access.exp);
      expect(marker.sub).toBe(access.sub);
    });
  }
);
