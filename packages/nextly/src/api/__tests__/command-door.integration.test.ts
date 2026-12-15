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
 *   cookie alone is 401 with a bearer challenge; a chat-app pass, standing on
 *   the site, is 401.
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
const CHAT_APP_PASS_ID = "ncc_00000000000000000000000000000c4b";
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
    let chatAppPass: string;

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
      // Nothing issues chat-app passes yet: a standing row of that purpose
      // and a token signed for it stand in for one.
      const now = Date.now();
      await store.insert({
        id: CHAT_APP_PASS_ID,
        purpose: "chat-app-pass",
        userId: rootId,
        familyId: CHAT_APP_PASS_ID,
        parentId: null,
        agentName: "a chat app",
        door: "chat-app",
        machine: null,
        refreshTokenHash: null,
        refreshGeneration: 0,
        sessionEpoch: 0,
        createdAt: now,
        lastUsedAt: null,
        idleEndsAt: null,
        endsAt: now + 60 * 60 * 1000,
        revokedAt: null,
        revokedReason: null,
      });
      chatAppPass = await signAccessToken(
        { sub: rootId, cid: CHAT_APP_PASS_ID },
        SECRET,
        900,
        "chatAppPass"
      );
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

    it("takes a CLI sign-in and an agent pass by bearer, and refuses a session cookie and a chat-app pass", async () => {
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

      const chatApp = await call("POST", bearer(chatAppPass));
      expect(chatApp.status).toBe(401);
      expect(chatApp.headers.get("www-authenticate")).toBe(
        'Bearer error="invalid_token"'
      );
    });

    it("makes an address wait after 10 refused tokens, with Retry-After", async () => {
      await storeLevel("full");
      const address = { "x-forwarded-for": "198.51.100.23" };
      for (let i = 0; i < 10; i++) {
        const refused = await call("POST", {
          ...bearer(chatAppPass),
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
