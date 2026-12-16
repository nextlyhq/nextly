/**
 * The command line's sign-in routes boot the app before they are served.
 *
 * A sign-in's start, its poll, its exchange and its renewal carry neither a
 * session nor a bearer token: the command line has none yet, and proves
 * itself with what the request body holds. The cold-boot guard in front of
 * the direct-dispatch branches initialises services only for a request that
 * presents a credential, so on a cold handler (`createDynamicHandlers({
 * config })` with no instrumentation) these routes would reach the site's
 * services before anything had started them, and the first sign-in after a
 * cold start would fail.
 *
 * The routes' handlers are mocked behind their real wiring, so what is
 * asserted is only the order: the boot, then the route. The rest of the
 * service graph is mocked empty to keep this file under the module budget's
 * heavy line; a request that reached any of it would fail on Vitest's
 * missing-export error.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const order = vi.hoisted(() => [] as string[]);

vi.mock("../route-handler", async importOriginal => ({
  ...(await importOriginal<typeof import("../route-handler")>()),
  ensureServicesInitialized: vi.fn(async () => {
    order.push("boot");
  }),
}));

vi.mock("../api/cli-sign-in", () => ({
  createCliSignInHandlers: () => ({}),
  dispatchCliSignIn: vi.fn(async () => {
    order.push("sign-in route");
    return new Response("{}", { status: 201 });
  }),
}));

vi.mock("../services/index", () => ({}));
vi.mock("../dispatcher/dispatcher", () => ({}));
vi.mock("../auth/handlers/deps-bridge", () => ({}));
vi.mock("../plugins/plugin-context", () => ({}));
vi.mock("../auth/handlers/router", () => ({}));
vi.mock("../api/versions-access", () => ({}));
vi.mock("../api/dashboard-summary", () => ({}));
vi.mock("../services/dashboard/attention-source", () => ({}));
vi.mock("../api/webhooks", () => ({}));
vi.mock("../direct-api/nextly", () => ({}));
vi.mock("../api/dashboard", () => ({}));
vi.mock("../api/releases", () => ({}));
vi.mock("../domains/singles/services/single-query-service", () => ({}));
vi.mock("../domains/singles/services/single-document-access", () => ({}));

import { createDynamicHandlers } from "../routeHandler";
import { sanitizeConfig } from "../shared/types/config";

// Set before the handler validates the environment.
process.env.DB_DIALECT = process.env.DB_DIALECT ?? "sqlite";
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

/** A request with no session and no bearer token, as the command line sends. */
function fromTheCommandLine(path: string[], body: unknown) {
  const handlers = createDynamicHandlers({
    config: sanitizeConfig({ collections: [] }),
  });
  const req = new Request(`http://localhost/api/${path.join("/")}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return handlers.POST(req, { params: Promise.resolve({ params: path }) });
}

beforeEach(() => {
  order.length = 0;
});

describe("the command line's sign-in on a cold handler", () => {
  it.each([
    ["a browser sign-in's start", ["cli-sign-in", "browser"], {}],
    ["a phone sign-in's start", ["cli-sign-in", "phone"], {}],
    [
      "a phone sign-in's poll",
      ["cli-sign-in", "phone", "token"],
      { pollToken: "ncr_x" },
    ],
    [
      "a browser sign-in's exchange",
      ["cli-sign-in", "browser", "ncr_x", "token"],
      { code: "c", codeVerifier: "v" },
    ],
    ["a renewal", ["cli-sign-in", "renew"], { refreshToken: "r" }],
  ])("boots the app before serving %s", async (_case, path, body) => {
    const res = await fromTheCommandLine(path, body);
    expect(order).toEqual(["boot", "sign-in route"]);
    expect(res.status).toBe(201);
  });
});
