/**
 * The auth router's answers, request by request, held to the ones recorded before its routes
 * became rows of the REST operations table: which handler answers each method and path, and what
 * the router itself does around it.
 *
 * Every handler module is replaced by one that answers with its own name, so a request's answer
 * says which handler the router chose and nothing else. Each request is asked four times: with
 * the auth rate limit admitting it (the handler, the status, and the `no-store` the router adds),
 * with the limit refusing every request (which paths it counts before their handler, and the
 * setup handler's own limit), from another site (the origin check the router runs for a
 * refresh), and with every handler refusing for CSRF (which refusals the router writes to the
 * audit log).
 *
 * The requests are every method of every auth path, and of near misses around each: a trailing
 * slash, one segment more or less, another case, a word before it, and names every JavaScript
 * object inherits (`constructor`, `__proto__`), which a lookup by plain object would answer.
 *
 * What separates a correct move from a plausible broken one: a path answered by another handler,
 * a near miss answered at all, a route the limit counts before its handler no longer counted (or
 * one counted that was not), a refresh from another site let through, and a CSRF refusal no
 * longer audited.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

const { walk, standIn } = vi.hoisted(() => {
  const state = {
    /** How each stand-in handler answers: as itself, or refusing for CSRF. */
    mode: "answer" as "answer" | "csrf",
    /** What the auth rate limit says to every request. */
    limiterAllows: true,
  };
  /** A stand-in handler: it answers with its own name and how it was called. */
  const standInFor =
    (name: string) =>
    (
      _request: Request,
      _deps: unknown,
      options?: object
    ): Promise<Response> => {
      const headers = {
        "content-type": "application/json",
        "x-walk-handler": name,
        // Setup alone counts a wrong setup token itself: the router hands it the limit to do so.
        "x-walk-own-limit":
          options !== undefined && "limitWithoutValidToken" in options
            ? "1"
            : "0",
      };
      return Promise.resolve(
        state.mode === "csrf"
          ? new Response(
              JSON.stringify({ error: { code: "CSRF_FAILED", message: "x" } }),
              { status: 403, headers }
            )
          : new Response("{}", { status: 200, headers })
      );
    };
  return { walk: state, standIn: standInFor };
});

vi.mock("../accept-invite", () => ({
  handleAcceptInvite: standIn("accept-invite"),
}));
vi.mock("../auth-ui", () => ({ handleAuthUi: standIn("auth-ui") }));
vi.mock("../challenge-resolve", () => ({
  handleChallengeResolve: standIn("challenge-resolve"),
}));
vi.mock("../change-password", () => ({
  handleChangePassword: standIn("change-password"),
}));
vi.mock("../csrf", () => ({ handleCsrf: standIn("csrf") }));
vi.mock("../forgot-password", () => ({
  handleForgotPassword: standIn("forgot-password"),
}));
vi.mock("../login", () => ({ handleLogin: standIn("login") }));
vi.mock("../logout", () => ({ handleLogout: standIn("logout") }));
vi.mock("../pending", () => ({ handlePending: standIn("pending") }));
vi.mock("../refresh", () => ({ handleRefresh: standIn("refresh") }));
vi.mock("../register", () => ({ handleRegister: standIn("register") }));
vi.mock("../reset-password", () => ({
  handleResetPassword: standIn("reset-password"),
}));
vi.mock("../session", () => ({ handleSession: standIn("session") }));
vi.mock("../set-initial-password", () => ({
  handleSetInitialPassword: standIn("set-initial-password"),
}));
vi.mock("../setup", () => ({
  handleSetupStatus: standIn("setup-status"),
  handleSetup: standIn("setup"),
}));
vi.mock("../verify-email", () => ({
  handleVerifyEmail: standIn("verify-email"),
  handleResendVerification: standIn("verify-email-resend"),
}));
vi.mock("../first-admin-link", () => ({
  handleFirstAdminLink: standIn("first-admin-link"),
}));
// Every request comes from one known address, so the limit is judged by its budget alone.
vi.mock("../../../utils/get-trusted-client-ip", () => ({
  getTrustedClientIp: () => "203.0.113.7",
}));
vi.mock("../../middleware/rate-limiter", () => ({
  authRateLimiter: () => ({
    check: () =>
      Promise.resolve(
        walk.limiterAllows
          ? {
              allowed: true,
              remaining: 1,
              resetAt: new Date(Date.now() + 60_000),
            }
          : {
              allowed: false,
              remaining: 0,
              resetAt: new Date(Date.now() + 60_000),
            }
      ),
  }),
}));

import { routeAuthRequest, type AuthRouterDeps } from "../router";

/** The recorded answers; `NEXTLY_RECORD_AUTH_ANSWERS=1` records them from the router as it is. */
const FIXTURE = join(__dirname, "fixtures", "auth-route-answers.json");

/** This site's address, and the one other site the walk sends from. */
const SITE = "http://localhost";
const OTHER_SITE = "https://other.example";

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/** Every path the auth router answers today, as `params.slice(1).join("/")` hands it over. */
const AUTH_PATHS = [
  "setup-status",
  "session",
  "csrf",
  "ui",
  "pending",
  "login",
  "challenge/resolve",
  "logout",
  "refresh",
  "setup",
  "register",
  "forgot-password",
  "reset-password",
  "accept-invite",
  "set-initial-password",
  "first-admin-link",
  "verify-email",
  "verify-email/resend",
  "change-password",
];

/** Paths near no route, which must answer nothing. */
const OTHER_PATHS = [
  "",
  "x",
  "auth",
  "constructor",
  "__proto__",
  "toString",
  "hasOwnProperty",
  "challenge",
  "resolve",
  "verify",
  "resend",
];

/** A path and its near misses. */
function nearMisses(path: string): string[] {
  const segments = path.split("/");
  return [
    path,
    `${path}/`,
    `${path}/x`,
    `x/${path}`,
    `${path}/constructor`,
    path.toUpperCase(),
    path.replaceAll("-", "_"),
    ...(segments.length > 1 ? [segments.slice(0, -1).join("/")] : []),
  ];
}

const PATHS = [
  ...new Set([...AUTH_PATHS.flatMap(nearMisses), ...OTHER_PATHS]),
].sort();

/** The router's dependencies the walk reaches: the rest throw, so a reach for one is seen. */
function routerDeps(audits: unknown[]): AuthRouterDeps {
  const used: Partial<AuthRouterDeps> = {
    secret: "walk-secret-that-is-at-least-32-characters-long!",
    isProduction: false,
    allowedOrigins: [SITE],
    trustProxy: false,
    trustedProxyIps: [],
    authRateLimit: { requestsPerHour: 10, windowMs: 3_600_000 },
    auditLog: {
      write: event => {
        audits.push(event);
        return Promise.resolve();
      },
    },
  };
  return new Proxy(used, {
    get(target, key) {
      if (key in target) return target[key as keyof AuthRouterDeps];
      if (key === "then") return undefined;
      return () => {
        throw new Error(`the walk reached the router's ${String(key)}`);
      };
    },
  }) as AuthRouterDeps;
}

interface Asked {
  handler: string | null;
  status: number | null;
}

/** One request to the router, answered as which handler answered and the status. */
async function ask(
  method: string,
  path: string,
  origin: string,
  audits: unknown[]
): Promise<Asked & { noStore: boolean; ownLimit: boolean }> {
  const request = new Request(`${SITE}/admin/api/auth/${path}`, {
    method,
    headers: { origin },
  });
  const response = await routeAuthRequest(request, path, routerDeps(audits));
  return {
    handler: response?.headers.get("x-walk-handler") ?? null,
    status: response?.status ?? null,
    noStore: response?.headers.get("cache-control") === "no-store",
    ownLimit: response?.headers.get("x-walk-own-limit") === "1",
  };
}

/** Everything the walk records about one request. */
interface AuthAnswer {
  method: string;
  path: string;
  admitted: Asked & { noStore: boolean; ownLimit: boolean };
  limited: Asked;
  fromAnotherSite: Asked;
  csrfAudited: boolean;
}

async function answersNow(): Promise<AuthAnswer[]> {
  const answers: AuthAnswer[] = [];
  for (const method of METHODS) {
    for (const path of PATHS) {
      walk.mode = "answer";
      walk.limiterAllows = true;
      const admitted = await ask(method, path, SITE, []);
      walk.limiterAllows = false;
      const { handler, status } = await ask(method, path, SITE, []);
      walk.limiterAllows = true;
      const other = await ask(method, path, OTHER_SITE, []);
      walk.mode = "csrf";
      const audits: unknown[] = [];
      await ask(method, path, SITE, audits);
      answers.push({
        method,
        path,
        admitted,
        limited: { handler, status },
        fromAnotherSite: { handler: other.handler, status: other.status },
        csrfAudited: audits.length > 0,
      });
    }
  }
  walk.mode = "answer";
  return answers;
}

afterAll(() => {
  walk.mode = "answer";
  walk.limiterAllows = true;
});

describe("the auth router's answers", () => {
  if (process.env.NEXTLY_RECORD_AUTH_ANSWERS === "1") {
    it("records them", async () => {
      const answers = await answersNow();
      writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 1)}\n`);
      expect(answers.length).toBeGreaterThan(0);
    });
    return;
  }

  it("are the recorded ones, request by request", async () => {
    const recorded = JSON.parse(readFileSync(FIXTURE, "utf8")) as AuthAnswer[];
    const now = await answersNow();
    const key = (answer: AuthAnswer) => `${answer.method} /${answer.path}`;
    const nowByKey = new Map(now.map(answer => [key(answer), answer]));
    const changed = recorded
      .filter(
        answer =>
          JSON.stringify(nowByKey.get(key(answer))) !== JSON.stringify(answer)
      )
      .map(key);
    expect(changed).toEqual([]);
    expect(now.map(key).sort()).toEqual(recorded.map(key).sort());
  });

  it("recorded every route's handler, and near misses answered by none", () => {
    // A record of a walk that reached no handler would agree with a router that answers nothing.
    const recorded = JSON.parse(readFileSync(FIXTURE, "utf8")) as AuthAnswer[];
    const handlers = new Set(
      recorded.map(answer => answer.admitted.handler).filter(Boolean)
    );
    expect(handlers.size).toBe(19);
    const answered = recorded.filter(
      answer => answer.admitted.handler !== null
    );
    expect(answered.length).toBe(19);
  });
});
