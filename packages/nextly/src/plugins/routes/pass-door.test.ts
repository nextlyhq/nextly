/**
 * A route that takes AI apps' passes, through the dispatcher: when the option is
 * in force, that a signed token is judged as a pass and as nothing else, that
 * every refusal reads alike, and that every other caller is served as at any
 * other route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/middleware", () => ({
  requireAuthentication: vi.fn(),
  requirePermission: vi.fn(),
  isErrorResponse: (x: unknown) =>
    !!x && typeof x === "object" && "statusCode" in x,
}));

vi.mock("../../di/service-access", () => ({ getService: () => ({}) }));

// The test's one token is told by its text, as a signed one is by its claims.
vi.mock("../../auth/cli-credentials/access-claims", async original => ({
  ...(await original<
    typeof import("../../auth/cli-credentials/access-claims")
  >()),
  aiAppPassIdOf: async (token: string) =>
    token === "head.body.signature" ? "pass-1" : null,
}));

import type {
  AiAppPassRefusal,
  AiAppPasses,
  CheckedAiAppPass,
} from "../../auth/cli-credentials/ai-app-passes";
import { requireAuthentication } from "../../auth/middleware";
import { InMemoryRateLimitStore } from "../../middleware/rate-limit";
import {
  openRestLimitGate,
  runWithRestLimitGate,
} from "../../middleware/rest-limit-gate";
import {
  createRestLimits,
  PASS_REQUESTS_A_MINUTE,
} from "../../middleware/rest-limits";
import { setNextlyLogger } from "../../observability/logger";
import type { PluginContext } from "../plugin-context";

import { runPluginRoute } from "./dispatch";
import type { RouteMatch } from "./route-registry";
import type { PluginRouteContext, PluginRoutePassDoor } from "./route-types";

const AUDIENCE = "https://cms.example.com/admin/api/door";
const TOKEN = "head.body.signature";
const PASS: CheckedAiAppPass = {
  credentialId: "ncc_0123456789abcdef0123456789abcdef",
  connectionId: "connection-1",
  userId: "person-1",
  appName: "Chat Helper",
  audience: AUDIENCE,
  expiresAt: new Date(Date.now() + 60_000),
  clientId: "https://chat.example.net/client.json",
  scope: "read",
  ceiling: { level: "read", collections: ["posts"] },
};

const check = vi.fn<AiAppPasses["check"]>();
const stands = vi.fn<PluginRoutePassDoor["stands"]>();
const handler = vi.fn((_req: Request, _ctx: PluginRouteContext) =>
  Response.json({ ok: true })
);

/** The route, on a site that lists its plugin or doesn't, at `audience` or nowhere. */
function door({ listed = true, audience = AUDIENCE as string | null } = {}) {
  return {
    pluginName: "door",
    route: {
      method: "POST",
      path: "/door",
      mount: "root",
      checksAccess: true,
      acceptsPass: {
        actsOnlyThroughAgent: true,
        audience: () => audience,
        stands,
        challenge: credential => `Bearer realm="${credential}"`,
      },
      handler,
    },
    baseCtx: {
      self: { name: "door", collections: {}, singles: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      auth: listed ? { aiAppPasses: { check } } : {},
    } as unknown as PluginContext,
    params: {},
  } satisfies RouteMatch;
}

const request = (headers: Record<string, string> = {}, search = "") =>
  new Request(`${AUDIENCE}${search}`, { method: "POST", headers });
const withPass = { authorization: `Bearer ${TOKEN}` };

/** A refusal's body, without the id each request has of its own. */
async function refusal(response: Response) {
  const { error } = (await response.json()) as {
    error: Record<string, unknown>;
  };
  const { requestId, ...rest } = error;
  expect(requestId).toEqual(expect.any(String));
  return rest;
}

let logged: string[];

beforeEach(() => {
  vi.clearAllMocks();
  logged = [];
  const log = (...line: unknown[]) => void logged.push(JSON.stringify(line));
  setNextlyLogger({ info: log, warn: log, error: log, debug: log });
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation(log);
  }
  check.mockResolvedValue({ ok: true, pass: PASS });
  stands.mockResolvedValue(true);
  vi.mocked(requireAuthentication).mockResolvedValue({
    statusCode: 401,
    error: "Authentication required",
    message: "Authentication required.",
  } as never);
});

afterEach(() => {
  setNextlyLogger(undefined);
  vi.restoreAllMocks();
});

describe("a route that takes AI apps' passes", () => {
  it("serves an app with its agent, as no user and no key", async () => {
    const response = await runPluginRoute(request(withPass), door());
    expect(response.status).toBe(200);
    expect(check).toHaveBeenCalledWith(TOKEN, { audience: AUDIENCE });
    const ctx = handler.mock.calls[0]?.[1];
    expect(ctx).toMatchObject({ user: null, caller: null, principal: null });
    expect(ctx?.agent?.pass).toEqual(PASS);
    expect(requireAuthentication).not.toHaveBeenCalled();
  });

  it("is the route it is without the option where the site doesn't list the plugin, or has no address", async () => {
    for (const at of [door({ listed: false }), door({ audience: null })]) {
      const response = await runPluginRoute(request(withPass), at);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(requireAuthentication).toHaveBeenCalledOnce();
      vi.mocked(requireAuthentication).mockClear();
    }
    expect(check).not.toHaveBeenCalled();
  });

  it("answers every token that isn't good with one 401, the plugin's challenge and no reason", async () => {
    const reasons: AiAppPassRefusal[] = [
      "invalid",
      "expired",
      "revoked",
      "wrong-door",
      "account",
    ];
    const bodies = [];
    for (const reason of reasons) {
      check.mockResolvedValueOnce({ ok: false, reason });
      // A staff cookie beside the token changes nothing: the token decides.
      const response = await runPluginRoute(
        request({ ...withPass, cookie: "nextly_session=staff" }),
        door()
      );
      expect(response.status, reason).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        'Bearer realm="invalid"'
      );
      expect(response.headers.get("cache-control")).toContain("no-store");
      bodies.push(await refusal(response));
    }
    // One ended on the plugin's own record reads the same.
    stands.mockResolvedValueOnce(false);
    bodies.push(await refusal(await runPluginRoute(request(withPass), door())));

    expect(new Set(bodies.map(body => JSON.stringify(body))).size).toBe(1);
    expect(bodies[0]).toMatchObject({ code: "AUTH_REQUIRED" });
    expect(handler).not.toHaveBeenCalled();
    expect(requireAuthentication).not.toHaveBeenCalled();
    // Why is in the log, and the token is not.
    expect(logged.join()).toContain("ai-app-pass-revoked");
    expect(logged.join()).toContain("ai-app-pass-connection-ended");
    expect(logged.join()).not.toContain(TOKEN);
  });

  it("answers 'try again later', with no challenge and no reason, while the site serves the app nothing", async () => {
    const bodies = [];
    for (const reason of ["ai-access-off", "person-not-allowed"] as const) {
      check.mockResolvedValueOnce({ ok: false, reason });
      const response = await runPluginRoute(request(withPass), door());
      expect(response.status, reason).toBe(503);
      expect(response.headers.get("www-authenticate")).toBeNull();
      bodies.push(JSON.stringify(await refusal(response)));
    }
    expect(bodies[1]).toBe(bodies[0]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("never reads a token in the address, and never logs it", async () => {
    const response = await runPluginRoute(
      request({}, `?access_token=${TOKEN}`),
      door()
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer realm="none"'
    );
    expect(check).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain(TOKEN);
    expect(logged.join()).not.toContain(TOKEN);
  });

  it("serves a key as at any other route, and gives it no agent", async () => {
    vi.mocked(requireAuthentication).mockResolvedValue({
      userId: "maker",
      permissions: [],
      grants: [],
      roles: [],
      authMethod: "api-key",
      apiKeyId: "key-1",
    });
    const response = await runPluginRoute(
      request({ authorization: "Bearer nx_live_key" }),
      door()
    );
    expect(response.status).toBe(200);
    const ctx = handler.mock.calls[0]?.[1];
    expect(ctx?.user?.id).toBe("maker");
    expect(ctx).not.toHaveProperty("agent");
    expect(check).not.toHaveBeenCalled();
  });

  it.each([
    ["that stands", () => undefined, 200],
    [
      "at a site whose AI access is off",
      () => check.mockResolvedValue({ ok: false, reason: "ai-access-off" }),
      503,
    ],
    [
      "ended on the plugin's record alone",
      () => stands.mockResolvedValue(false),
      401,
    ],
  ])(
    "looks a pass %s up no more than its budget lets it, however fast it asks",
    async (_which, arrange, status) => {
      arrange();
      const windowMs = 1_000;
      const budget = PASS_REQUESTS_A_MINUTE / 60;
      const limits = createRestLimits(
        {
          enabled: true,
          windowMs,
          store: new InMemoryRateLimitStore(),
        },
        {
          sessionUser: async () => null,
          lookupKey: async () => null,
          debitKey: async () => null,
        }
      );
      const at = door();
      const counted = {
        ...at,
        route: { ...at.route, rateLimit: "handler" as const },
      };
      vi.useFakeTimers({ toFake: ["Date"] });
      const statuses: number[] = [];
      try {
        for (let i = 0; i < budget + 5; i += 1) {
          const req = request(withPass);
          const response = await runWithRestLimitGate(
            openRestLimitGate(limits, req),
            () => runPluginRoute(req, counted)
          );
          statuses.push(response.status);
        }
      } finally {
        vi.useRealTimers();
      }
      expect(statuses).toEqual([
        ...Array.from({ length: budget }, () => status),
        ...Array.from({ length: 5 }, () => 429),
      ]);
      expect(check).toHaveBeenCalledTimes(budget);
    }
  );

  it("ends the agent with the request: once its answer is read, or its reader has gone", async () => {
    for (const leave of [
      (response: Response) => response.text(),
      (response: Response) => response.body?.cancel(),
    ]) {
      let open: () => void = () => {};
      const left = new Promise<void>(resolve => {
        open = resolve;
      });
      let kept: Promise<unknown> = Promise.resolve();
      handler.mockImplementationOnce((_req, ctx) => {
        // What the handler leaves running, in the request's own context.
        kept = left.then(() =>
          ctx.agent?.asPerson(async () => "done", { changes: false })
        );
        kept.catch(() => undefined);
        return Response.json({ ok: true });
      });
      check.mockClear();
      await leave(await runPluginRoute(request(withPass), door()));
      open();
      await expect(kept).rejects.toMatchObject({ code: "FORBIDDEN" });
      // At the door, and not again.
      expect(check).toHaveBeenCalledOnce();
    }
  });

  it("answers a fault while the pass is read as a fault, never as a refusal", async () => {
    check.mockRejectedValueOnce(new Error("postgres://admin:hunter2@db"));
    const response = await runPluginRoute(request(withPass), door());
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("hunter2");
    expect(handler).not.toHaveBeenCalled();
  });
});
