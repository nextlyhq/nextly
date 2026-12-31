/**
 * The command door, `{api}/command`, through the REST catch-all's handlers
 * called directly, with nothing in front of them: no Next.js middleware and
 * no proxy. Real people, a real session, and CLI credentials the real
 * credential service issued on the site's own database.
 *
 * - A fresh site is Off, and every verb and path under the door answers 404,
 *   with a valid sign-in too. Under `NEXTLY_AI=off`, Full stored reads Off
 *   and the door still answers 404.
 * - Open, the door takes a bearer CLI sign-in and an agent pass, and is
 *   answered that no operation by the ID asked runs through it (what runs
 *   is held in `command-door-runs.integration.test.ts`). A signed-in person's session
 *   cookie alone is 401 with a bearer challenge; an AI-app pass the site
 *   issued, standing, is 401.
 * - The same AI-app pass is refused by the rest of the API too: as a bearer
 *   token at the REST API and as the admin's session cookie, where the
 *   person's own session is let in.
 * - A browser request from another site is 403, and neither it nor a
 *   preflight to the door carries a CORS header, though `security.cors`
 *   allows that origin and the rest of the API answers it with one.
 * - Ten refused tokens from one address make it wait: 429 with
 *   `Retry-After`.
 * - Every answer carries `Cache-Control: no-store`.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  askedBy,
  CLIENT as AI_APP_CLIENT,
  EXCHANGE as AI_APP_EXCHANGE,
  PLUGIN,
} from "../../auth/cli-credentials/__tests__/ai-app-client";
import { createCliCredentialService } from "../../auth/cli-credentials/service";
import {
  CURRENT_PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "../command-door/discovery/protocol";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { sanitizeConfig } from "../../shared/types/config";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { MetaService } from "../../domains/meta/services/meta-service";
import { seedAllPermissions } from "../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { SUPER_ADMIN_SLUG } from "../../services/access/super-admin";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
type Verb = (typeof VERBS)[number];

type Handlers = ReturnType<typeof createDynamicHandlers>;

/** One request to `path` through the catch-all's `method` handler. */
function call(
  method: Verb,
  headers: Record<string, string> = {},
  path: string[] = ["command"],
  handlers: Handlers = createDynamicHandlers()
): Promise<Response> {
  const req = new Request(`${SITE}/api/${path.join("/")}`, {
    method,
    // Every call names the protocol version the site serves, as the command
    // line does; a test of another version names its own.
    headers: {
      "x-forwarded-for": "203.0.113.50",
      [PROTOCOL_VERSION_HEADER]: String(CURRENT_PROTOCOL_VERSION),
      ...headers,
    },
    // A POST names an operation no list holds: let in, it is answered as
    // one that does not run here.
    ...(method === "POST"
      ? { body: JSON.stringify({ operation: "nothing.here", input: {} }) }
      : {}),
  });
  return handlers[method](req, { params: Promise.resolve({ params: path }) });
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** The CORS headers on an answer. */
const corsHeaders = (response: Response) =>
  [...response.headers.keys()].filter(name =>
    name.startsWith("access-control-")
  );

async function messageOf(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error?: { message?: string } };
  return body.error?.message;
}

for (const dialect of getConfiguredTestDialects()) {
  describe(`the command door — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let session: string;
    let signIn: string;
    let pass: string;
    let aiAppPass: string;

    /** Store `level` as the setting, as a change in Settings would. */
    async function storeLevel(level: string): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    /** Record a boot's AI lock as the environment sets it. */
    function bootWith(variable: string | undefined) {
      vi.stubEnv("NEXTLY_AI", variable);
      _resetEnvCache();
      recordAILock({ environment: process.env });
    }

    beforeAll(async () => {
      bootWith(undefined);
      // Proxy headers trusted, so each test names its client's address.
      t = await createTestNextly({ dialect, security: { trustProxy: true } });
      meta = new MetaService(t.adapter, consoleLogger);
      await seedAllPermissions();
      const root = await t.nextly.users.create({
        email: "root@command-door.test",
        password: "Password123!",
        data: { name: "Root Owner", isActive: true },
      });
      const rootId = String((root.item as { id: string | number }).id);
      const [role] = await t.adapter.select<{ id: unknown }>("roles", {
        columns: ["id"],
        where: { and: [{ column: "slug", op: "=", value: SUPER_ADMIN_SLUG }] },
      });
      session = await signAccessToken(
        await buildClaims({
          userId: rootId,
          email: "root@command-door.test",
          name: "root",
          image: null,
          roleIds: role ? [String(role.id)] : [],
          sessionEpoch: 0,
        }),
        SECRET
      );
      const store = cliCredentialStore(t.adapter);
      const credentials = createCliCredentialService({ store, secret: SECRET });
      const made = await credentials.signIn({ userId: rootId, machine: null });
      if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
      signIn = made.accessToken;
      const verified = await credentials.verify(signIn, "command");
      if (!verified.ok)
        throw new Error(`sign-in unverified: ${verified.reason}`);
      const issued = await credentials.issueAgentPass({
        from: verified.credential,
        agentName: "an agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      pass = issued.accessToken;
      // A real AI-app pass, begun on the person's consent and exchanged for
      // its tokens, as the AI apps' door would.
      const consent = await credentials.beginAiAppConsent({
        userId: rootId,
        connectionId: "command-door-connection",
        appName: "An AI app",
        audience: `${SITE}/admin/api/mcp`,
        ...AI_APP_CLIENT,
        issuedBy: PLUGIN,
        // The person's epoch as it stands, as their admin session carries it.
        sessionEpoch: (await credentials.sessionEpochOf(rootId)) ?? -1,
      });
      if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
      const aiApp = await credentials.issueAiAppPass(
        consent.grantCode,
        AI_APP_EXCHANGE,
        askedBy(`${SITE}/admin/api/mcp`)
      );
      if (!aiApp.ok) throw new Error(`AI-app pass refused: ${aiApp.reason}`);
      aiAppPass = aiApp.accessToken;
      // The control for the refusals below: the AI apps' door takes it.
      const atItsDoor = await credentials.verifyAiAppPass(aiAppPass, {
        audience: `${SITE}/admin/api/mcp`,
        plugin: PLUGIN,
      });
      if (!atItsDoor.ok) {
        throw new Error(`AI-app pass unverified: ${atItsDoor.reason}`);
      }
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      bootWith(undefined);
      await meta.delete(AI_ACCESS_META_KEY);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      _resetEnvCache();
    });

    it("answers 404 to every verb and path on a fresh site, which is Off", async () => {
      for (const method of VERBS) {
        for (const path of [["command"], ["command", "discovery"]]) {
          const response = await call(method, bearer(signIn), path);
          expect(response.status, `${method} /${path.join("/")}`).toBe(404);
          expect(response.headers.get("cache-control")).toBe("no-store");
        }
      }
    });

    it("answers 404 under NEXTLY_AI=off with Full stored", async () => {
      await storeLevel("full");
      bootWith("off");
      for (const path of [["command"], ["command", "discovery"]]) {
        const response = await call("POST", bearer(signIn), path);
        expect(response.status).toBe(404);
        expect(await messageOf(response)).toBe("Not found.");
      }
      // The control: unlocked, the same call is let in.
      bootWith(undefined);
      expect(await messageOf(await call("POST", bearer(signIn)))).toBe(
        "No operation by that ID runs through this door."
      );
    });

    it("answers a session cookie 404 like any other request while it is shut", async () => {
      const cookie = { cookie: `nextly_session=${session}` };
      const refusal = async (headers: Record<string, string>) => {
        const response = await call("POST", headers);
        return { status: response.status, message: await messageOf(response) };
      };
      const shut = { status: 404, message: "Not found." };
      // Off, as a fresh site is.
      expect(await refusal(bearer(signIn))).toEqual(shut);
      expect(await refusal(cookie)).toEqual(shut);
      expect(await refusal({ ...bearer(signIn), ...cookie })).toEqual(shut);
      // Locked off, whatever is stored.
      await storeLevel("full");
      bootWith("off");
      expect(await refusal(cookie)).toEqual(shut);
    });

    it("takes a CLI sign-in and an agent pass by bearer, and refuses a session cookie", async () => {
      await storeLevel("read-only");
      for (const token of [signIn, pass]) {
        const response = await call("POST", bearer(token));
        expect(response.status).toBe(404);
        expect(await messageOf(response)).toBe(
          "No operation by that ID runs through this door."
        );
      }
      const cookieOnly = await call("POST", {
        cookie: `nextly_session=${session}`,
      });
      expect(cookieOnly.status).toBe(401);
      expect(cookieOnly.headers.get("www-authenticate")).toBe("Bearer");
      expect(cookieOnly.headers.get("cache-control")).toBe("no-store");
      // Beside a token the cookie changes nothing: the token's caller is answered.
      const both = await call("POST", {
        ...bearer(signIn),
        cookie: `nextly_session=${session}`,
      });
      expect(both.status).toBe(404);
      expect(await messageOf(both)).toBe(
        "No operation by that ID runs through this door."
      );
      // Another site's browser is refused by the door itself.
      const elsewhere = await call("POST", {
        ...bearer(signIn),
        cookie: `nextly_session=${session}`,
        origin: "https://elsewhere.example",
      });
      expect(elsewhere.status).toBe(403);
    });

    it("refuses an AI-app pass by bearer", async () => {
      await storeLevel("read-only");
      const aiApp = await call("POST", bearer(aiAppPass));
      expect(aiApp.status).toBe(401);
      expect(aiApp.headers.get("www-authenticate")).toBe(
        'Bearer error="invalid_token"'
      );
    });

    it("refuses an AI-app pass at the REST API and as the admin's session, where the person's session is let in", async () => {
      // A REST route a signed-in person may read: the AI access setting.
      const route = ["ai-access"];
      // The control: the person's own session reads the route.
      const own = await call(
        "GET",
        { cookie: `nextly_session=${session}` },
        route
      );
      expect(own.status).toBe(200);
      // The pass as a bearer token: the REST API takes no AI-app pass.
      const asBearer = await call("GET", bearer(aiAppPass), route);
      expect(asBearer.status).toBe(401);
      // The pass as the admin's session cookie: it is no session.
      const asCookie = await call(
        "GET",
        { cookie: `nextly_session=${aiAppPass}` },
        route
      );
      expect(asCookie.status).toBe(401);
    });

    it("makes an address wait after 10 refused tokens, with Retry-After", async () => {
      await storeLevel("full");
      const address = { "x-forwarded-for": "198.51.100.23" };
      for (let i = 0; i < 10; i++) {
        const refused = await call("POST", {
          ...bearer(aiAppPass),
          ...address,
        });
        expect(refused.status).toBe(401);
      }
      const waiting = await call("POST", { ...bearer(signIn), ...address });
      expect(waiting.status).toBe(429);
      expect(Number(waiting.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(waiting.headers.get("cache-control")).toBe("no-store");
    });

    // Last: it builds the handlers with a config of its own.
    it("sends no CORS header and refuses another site's browser, whatever security.cors allows", async () => {
      await storeLevel("full");
      const allowed = "https://app.example";
      const handlers = createDynamicHandlers({
        config: sanitizeConfig({
          collections: [],
          security: { cors: { origin: [allowed] } },
        }),
      });
      const preflight = {
        origin: allowed,
        "access-control-request-method": "POST",
      };
      // The control: the API's own routes answer that origin's preflight.
      const elsewhere = await call(
        "OPTIONS",
        preflight,
        ["ai-access"],
        handlers
      );
      expect(elsewhere.headers.get("access-control-allow-origin")).toBe(
        allowed
      );

      const doorPreflight = await call(
        "OPTIONS",
        preflight,
        ["command"],
        handlers
      );
      expect(doorPreflight.status).toBe(403);
      expect(corsHeaders(doorPreflight)).toEqual([]);
      const fromAllowed = await call(
        "POST",
        { ...bearer(signIn), origin: allowed },
        ["command"],
        handlers
      );
      expect(fromAllowed.status).toBe(403);
      expect(corsHeaders(fromAllowed)).toEqual([]);
      const crossSite = await call(
        "POST",
        { ...bearer(signIn), "sec-fetch-site": "cross-site" },
        ["command"],
        handlers
      );
      expect(crossSite.status).toBe(403);
      // The site's own origin is not a browser of another site.
      const own = await call(
        "POST",
        { ...bearer(signIn), origin: SITE },
        ["command"],
        handlers
      );
      expect(own.status).toBe(404);
      expect(corsHeaders(own)).toEqual([]);
    });
  });
}
