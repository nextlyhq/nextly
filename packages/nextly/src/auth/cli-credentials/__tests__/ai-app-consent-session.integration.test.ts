/**
 * A consent to an AI-app pass, begun through a booted plugin's own
 * `ctx.auth.aiAppPasses`, with a real admin session and the admin's real
 * cross-site check, on every dialect. Nothing is stubbed: the session cookie
 * is the one the login endpoint sets, the CSRF cookie and token are the ones
 * the CSRF endpoint hands out, and the plugin's `ctx.auth` is the one the
 * boot built for it (`getPluginAuthApiFor`), so `verifyCsrf`, `currentUser`
 * and the session check are the production ones.
 *
 * - The consent page's same-site POST is begun as the signed-in person, and
 *   the pass names the booted plugin as its issuer.
 * - A POST without the CSRF token, one from another site, and a GET are each
 *   refused, and nothing is recorded.
 * - A session ended on another instance founds no pass, though the session
 *   check, cached for a few seconds, still admits it.
 * - The boot ends audience registration once every `init` has run.
 * - The app lists the plugin in `auth.aiAppPassPlugins` (here, the
 *   `pluginConsent` option), or the boot refuses.
 */

// The handlers sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET = "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateSqliteCoreTableStatements } from "../../../database/sqlite-core-tables";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  PluginContext,
  PluginDefinition,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../../schemas/cli-credentials";
import { ServiceContainer } from "../../../services/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import { COOKIE_NAMES } from "../../cookies/cookie-config";
import { handleCsrf } from "../../handlers/csrf";
import { buildAuthRouterDeps } from "../../handlers/deps-bridge";
import { handleLogin } from "../../handlers/login";
import { resetSessionStandingForTests } from "../../session/session-standing";

import { CEILING, CLIENT } from "./ai-app-client";

const ORIGIN = "http://localhost:3000";
const CONSENT_URL = `${ORIGIN}/admin/api/plugins/ai-door/consent`;
const AUDIENCE = `${ORIGIN}/admin/api/mcp`;
const EMAIL = "consent@example.com";
const PASSWORD = "Str0ng-P@ssw0rd!";

/** The plugin's context, captured in `init` so a test calls it as a route would. */
let captured: PluginContext | undefined;

/** A plugin that opens a door for AI apps, registering its audience in `init`. */
const door: PluginDefinition = {
  name: "@test/ai-door",
  version: "0.0.0",
  nextly: ">=0.0.1",
  capabilities: { auth: { aiAppPasses: true } },
  init: ctx => {
    ctx.auth.aiAppPasses?.registerAudience("/admin/api/mcp");
    captured = ctx;
  },
};

let current: TestNextly | undefined;
// The site's configured address, which the door's path is joined to at boot.
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  _resetEnvCache();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  resetSessionStandingForTests();
  await current?.destroy();
  current = undefined;
  captured = undefined;
});

/** The value a `Set-Cookie` header gives the named cookie. */
function cookieFrom(response: Response, name: string): string {
  const header = response.headers
    .getSetCookie()
    .find(cookie => cookie.startsWith(`${name}=`));
  if (header === undefined) throw new Error(`no ${name} cookie was set`);
  return decodeURIComponent(header.split(";")[0].slice(name.length + 1));
}

/** The browser's cookies after the CSRF endpoint and a sign-in. */
interface Browser {
  session: string;
  csrf: string;
  userId: string;
}

describe.each(getConfiguredTestDialects())(
  "an AI-app consent through a booted plugin's ctx.auth (%s)",
  (dialect: TestDialect) => {
    /**
     * Boot with the door listed, sign the person in through the login
     * endpoint with the CSRF endpoint's token, and keep the cookies a
     * browser would then send.
     */
    async function signedIn(): Promise<Browser> {
      current = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [door],
        pluginConsent: { rawSql: [], aiAppPasses: [door.name] },
      });
      if (dialect === "sqlite") {
        for (const statement of generateSqliteCoreTableStatements()) {
          await current.adapter.executeQuery(statement);
        }
      }
      const created = await new ServiceContainer(
        current.adapter
      ).users.createLocalUser({
        email: EMAIL,
        name: "Consenting Person",
        password: PASSWORD,
        isActive: true,
        emailVerification: "admin-vouched",
      });
      const deps = buildAuthRouterDeps(
        current.getService as unknown as (name: string) => unknown
      );
      const csrf = cookieFrom(
        await handleCsrf(new Request(`${ORIGIN}/admin/api/auth/csrf`), deps),
        COOKIE_NAMES.csrf
      );
      const login = await handleLogin(
        new Request(`${ORIGIN}/admin/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            cookie: `${COOKIE_NAMES.csrf}=${csrf}`,
          },
          body: JSON.stringify({
            csrfToken: csrf,
            email: EMAIL,
            password: PASSWORD,
          }),
        }),
        deps
      );
      expect(login.status).toBe(200);
      return {
        session: cookieFrom(login, COOKIE_NAMES.accessToken),
        csrf,
        userId: String(created.id),
      };
    }

    /** The consent page's request, as the browser sends it, with changes. */
    function consentRequest(
      browser: Browser,
      over: { method?: string; origin?: string; csrfHeader?: boolean } = {}
    ): Request {
      const headers: Record<string, string> = {
        Origin: over.origin ?? ORIGIN,
        cookie: `${COOKIE_NAMES.accessToken}=${browser.session}; ${COOKIE_NAMES.csrf}=${browser.csrf}`,
      };
      if (over.csrfHeader !== false) headers["x-csrf-token"] = browser.csrf;
      return new Request(CONSENT_URL, {
        method: over.method ?? "POST",
        headers,
      });
    }

    function passes() {
      const aiAppPasses = captured?.auth.aiAppPasses;
      if (!aiAppPasses) throw new Error("the door was not given its passes");
      return aiAppPasses;
    }

    const consentTo = (request: Request, connectionId: string) =>
      passes().beginConsent(request, {
        connectionId,
        appName: "An AI app",
        audience: AUDIENCE,
        ...CLIENT,
      });

    /** How many passes are stored, for any person. */
    async function storedPasses(): Promise<number> {
      if (!current) throw new Error("not booted");
      return (await current.adapter.select(CLI_CREDENTIALS_TABLE, {})).length;
    }

    it("begins the consent page's same-site POST as the signed-in person", async () => {
      const browser = await signedIn();
      const consent = await consentTo(consentRequest(browser), "same-site");
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      expect(consent.connectionId).toBe("same-site");
      const [row] = await current!.adapter.select<Record<string, unknown>>(
        CLI_CREDENTIALS_TABLE,
        {}
      );
      expect(row).toMatchObject({
        userId: browser.userId,
        connectionId: "same-site",
        audience: AUDIENCE,
        ceiling: JSON.stringify(CEILING),
      });
      // Bytes on MySQL, text on the others.
      const issuedBy = row?.issuedBy;
      expect(
        issuedBy instanceof Uint8Array
          ? new TextDecoder().decode(issuedBy)
          : issuedBy
      ).toBe(door.name);
    });

    it("refuses a POST without the CSRF token, and records nothing", async () => {
      const browser = await signedIn();
      expect(
        await consentTo(
          consentRequest(browser, { csrfHeader: false }),
          "no-token"
        )
      ).toEqual({ ok: false, reason: "invalid" });
      expect(await storedPasses()).toBe(0);
    });

    it("refuses a POST from another site, and records nothing", async () => {
      const browser = await signedIn();
      expect(
        await consentTo(
          consentRequest(browser, { origin: "https://evil.example" }),
          "other-site"
        )
      ).toEqual({ ok: false, reason: "invalid" });
      expect(await storedPasses()).toBe(0);
    });

    it("refuses a GET, and records nothing", async () => {
      const browser = await signedIn();
      expect(
        await consentTo(consentRequest(browser, { method: "GET" }), "a-get")
      ).toEqual({ ok: false, reason: "invalid" });
      expect(await storedPasses()).toBe(0);
    });

    it("refuses a session ended on another instance, though the session check still admits it, and records nothing", async () => {
      const browser = await signedIn();
      // A clock that does not move, so the session check's cached answer is
      // still fresh when the consent is asked: the window another instance's
      // change takes to reach this one.
      const frozen = performance.now();
      resetSessionStandingForTests({ now: () => frozen });
      const request = () => consentRequest(browser);
      expect(await captured?.auth.currentUser(request())).toMatchObject({
        id: browser.userId,
      });

      // Another instance ends the person's sessions, as a new password
      // does: their epoch moves on the row, and this instance's cache is not
      // told.
      const [person] = await current!.adapter.select<{
        session_epoch?: unknown;
        sessionEpoch?: unknown;
      }>("users", {
        where: { and: [{ column: "id", op: "=", value: browser.userId }] },
      });
      const epoch = Number(person?.session_epoch ?? person?.sessionEpoch ?? 0);
      await current!.adapter.update(
        "users",
        { session_epoch: epoch + 1 },
        { and: [{ column: "id", op: "=", value: browser.userId }] }
      );

      // The session check still admits the old session here.
      expect(await captured?.auth.currentUser(request())).toMatchObject({
        id: browser.userId,
      });
      expect(await consentTo(request(), "ended-session")).toEqual({
        ok: false,
        reason: "account",
      });
      expect(await storedPasses()).toBe(0);
    });

    it("throws for an audience registered after every init has run", async () => {
      await signedIn();
      expect(() => passes().registerAudience("/admin/api/late-door")).toThrow(
        NextlyError
      );
    });
  }
);

describe("the app's listing for an AI-app door", () => {
  it("refuses the boot when the app does not list the plugin, naming the listing", async () => {
    const booting = createTestNextly({ plugins: [door] });
    await expect(booting).rejects.toMatchObject({
      logContext: {
        reason: "capability-not-listed",
        capability: "capabilities.auth.aiAppPasses",
        configLine: 'auth: { aiAppPassPlugins: ["@test/ai-door"] }',
        testOption: 'pluginConsent: { aiAppPasses: ["@test/ai-door"] }',
      },
    });
    // The plugin never started: the refusal comes before any `init`.
    expect(captured).toBeUndefined();
  });

  it("starts the plugin, with its passes, when the app lists it", async () => {
    current = await createTestNextly({
      plugins: [door],
      pluginConsent: { rawSql: [], aiAppPasses: [door.name] },
    });
    expect(captured?.auth.aiAppPasses).toBeDefined();
  });
});
