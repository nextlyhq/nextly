/**
 * `POST /auth/first-admin-link`, apart from the database: CSRF is checked first; a password the
 * rules refuse is answered before the link is spent, so the link survives for another try; a link
 * the store will not spend, and an account no longer waiting for its password, get the one
 * invalid-credentials answer; a good link sets the password for the account it was made for and
 * issues no session, so signing in goes through login and every hook and challenge it runs. The store's own single use and expiry are covered on every dialect in
 * `auth/first-admin-link/__tests__/first-admin-link.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { AuthHookRegistry } from "../../pipeline/hooks";
import { handleFirstAdminLink } from "../first-admin-link";
import {
  hasAuthRateLimit,
  routeAuthRequest,
  type AuthRouterDeps,
} from "../router";

import { fakeSessionRows, fixtureIdentity } from "./session-row-fake";

const SECRET = "test-secret-that-is-at-least-32-characters-long!!";
const PASSWORD = "An0ther-Str0ng-P@ss!";

function makeDeps() {
  const state = { isActive: true, emailVerified: new Date() };
  const sessionRows = fakeSessionRows(async userId => ({
    userId,
    lockedUntil: null,
    passwordUpdatedAt: null,
    ...fixtureIdentity,
    ...state,
  }));
  return {
    secret: SECRET,
    isProduction: false,
    accessTokenTTL: 900,
    refreshTokenTTL: 604800,
    trustProxy: false,
    trustedProxyIps: [],
    fetchSessionRoles: vi
      .fn()
      .mockResolvedValue({ roleIds: [], validUntil: undefined }),
    fetchCustomFields: vi.fn().mockResolvedValue({}),
    withSessionRowTransaction: sessionRows.withSessionRowTransaction,
    sessionRows,
    authHooks: new AuthHookRegistry(),
    pluginCtx: {} as never,
    allowedOrigins: ["http://localhost:3000"],
    loginStallTimeMs: 0,
    auditLog: { write: vi.fn().mockResolvedValue(undefined) },
    requireEmailVerification: true,
    fetchAccountState: vi.fn().mockResolvedValue({
      userId: "u1",
      lockedUntil: null,
      passwordUpdatedAt: null,
      ...fixtureIdentity,
      ...state,
    }),
    setInitialPassword: vi.fn().mockResolvedValue({
      userId: "u1",
      passwordUpdatedAt: null,
      sessionEpoch: 0,
    }),
    findUserById: vi.fn().mockResolvedValue({
      id: "u1",
      email: "a@b.c",
      name: "A",
      image: null,
      isActive: true,
    }),
    spendFirstAdminLink: vi.fn(async (): Promise<string | null> => "u1"),
    firstAdminAwaitingPassword: vi.fn(async (): Promise<boolean> => true),
    passwordRuleBreaks: vi.fn((): readonly string[] => []),
  };
}

function post(
  body: Record<string, unknown>,
  { csrf = true }: { csrf?: boolean } = {}
): Request {
  return new Request("http://localhost:3000/admin/api/auth/first-admin-link", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(csrf ? { cookie: "nextly_csrf=tok" } : {}),
      origin: "http://localhost:3000",
    },
    body: JSON.stringify({ ...(csrf ? { csrfToken: "tok" } : {}), ...body }),
  });
}

describe("POST /auth/first-admin-link", () => {
  it("sets the password for the link's account, and issues no session: signing in goes through login", async () => {
    // A session here would skip the sign-in hooks and challenges login runs, so the link sets the
    // password alone.
    const deps = makeDeps();
    const res = await handleFirstAdminLink(
      post({ token: "link", newPassword: PASSWORD }),
      deps
    );
    expect(res.status).toBe(200);
    expect(deps.spendFirstAdminLink).toHaveBeenCalledWith("link");
    expect(deps.setInitialPassword).toHaveBeenCalledWith("u1", PASSWORD);
    expect(res.headers.getSetCookie().join("\n")).not.toMatch(
      /nextly_session|nextly_refresh/
    );
    expect(deps.sessionRows.insertRefreshToken).not.toHaveBeenCalled();
    expect(deps.auditLog.write).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "password-changed", targetUserId: "u1" })
    );
  });

  it("refuses without CSRF, spending nothing", async () => {
    const deps = makeDeps();
    const res = await handleFirstAdminLink(
      post({ token: "link", newPassword: PASSWORD }, { csrf: false }),
      deps
    );
    expect(res.status).toBe(403);
    expect(deps.spendFirstAdminLink).not.toHaveBeenCalled();
  });

  it("answers a password the rules refuse before spending the link", async () => {
    const deps = makeDeps();
    deps.passwordRuleBreaks.mockReturnValue(["Too short."]);
    const res = await handleFirstAdminLink(
      post({ token: "link", newPassword: "short" }),
      deps
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("Too short.");
    expect(deps.spendFirstAdminLink).not.toHaveBeenCalled();
    expect(deps.setInitialPassword).not.toHaveBeenCalled();
  });

  it("gives a link the store will not spend the generic refusal, and no session", async () => {
    const deps = makeDeps();
    deps.spendFirstAdminLink.mockResolvedValue(null);
    const res = await handleFirstAdminLink(
      post({ token: "used", newPassword: PASSWORD }),
      deps
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("AUTH_INVALID_CREDENTIALS");
    expect(deps.setInitialPassword).not.toHaveBeenCalled();
    expect(deps.sessionRows.insertRefreshToken).not.toHaveBeenCalled();
  });

  it("sets no password for an account that is not an administrator still without one", async () => {
    // A link minted for anyone else, by whatever holds core's secrets, is refused as a bad link is.
    const deps = makeDeps();
    deps.firstAdminAwaitingPassword.mockResolvedValue(false);
    const res = await handleFirstAdminLink(
      post({ token: "link", newPassword: PASSWORD }),
      deps
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("AUTH_INVALID_CREDENTIALS");
    expect(deps.firstAdminAwaitingPassword).toHaveBeenCalledWith("u1");
    expect(deps.setInitialPassword).not.toHaveBeenCalled();
  });

  it("gives an account no longer waiting for its password the same refusal, and no session", async () => {
    const deps = makeDeps();
    deps.setInitialPassword.mockRejectedValue(
      new NextlyError({ code: "INVALID_INPUT", publicMessage: "x" })
    );
    const res = await handleFirstAdminLink(
      post({ token: "link", newPassword: PASSWORD }),
      deps
    );
    expect(res.status).toBe(401);
    expect(deps.sessionRows.insertRefreshToken).not.toHaveBeenCalled();
  });

  it("names a missing token or password", async () => {
    const deps = makeDeps();
    const res = await handleFirstAdminLink(post({}), deps);
    expect(res.status).toBe(400);
    expect(deps.spendFirstAdminLink).not.toHaveBeenCalled();
  });

  it("is routed, under the auth rate limit", async () => {
    // A token-consuming path: an attacker holding no link could grind it, as reset-password.
    expect(hasAuthRateLimit("POST", "first-admin-link")).toBe(true);
    const deps = makeDeps() as unknown as AuthRouterDeps;
    const res = await routeAuthRequest(
      post({ token: "link", newPassword: PASSWORD }),
      "first-admin-link",
      {
        ...deps,
        authRateLimit: { requestsPerHour: 0, windowMs: 3_600_000 },
      }
    );
    expect(res?.status).toBe(200);
  });
});
