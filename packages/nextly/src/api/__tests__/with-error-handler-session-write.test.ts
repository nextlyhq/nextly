/**
 * `withErrorHandler` asks where a write made with the session comes from
 * before the handler runs, so every route handler that runs through it (the
 * `nextly/api/*` handlers an app mounts itself, the media handlers) is held
 * to the check the built-in router asks, a handler added later included.
 *
 * A real signed session and the real check; only the account check behind
 * the session answers yes. The handler records whether it ran.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/session/session-standing", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../auth/session/session-standing")
  >()),
  sessionTokenIsCurrent: async () => true,
}));

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { _resetEnvCache } from "../../shared/lib/env";
import { withErrorHandler } from "../with-error-handler";

const SECRET = "a-test-secret-of-at-least-thirty-two-characters";
const ORIGINAL_DB_DIALECT = process.env.DB_DIALECT;
process.env.DB_DIALECT = "sqlite";
process.env.NEXTLY_SECRET = SECRET;
_resetEnvCache();

afterAll(() => {
  if (ORIGINAL_DB_DIALECT === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = ORIGINAL_DB_DIALECT;
});

const OWN_ORIGIN = "http://localhost";
const OTHER_ORIGIN = "http://localhost:3423";

let ran = 0;
const handler = withErrorHandler(async (_request: Request) => {
  ran += 1;
  return Response.json({ ok: true });
});

beforeEach(() => {
  ran = 0;
});

async function sessionCookie(): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId: "u-1",
      email: "u-1@example.com",
      name: "u-1",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    SECRET
  );
  return `nextly_session=${token}`;
}

function send(method: string, headers: Record<string, string>) {
  return handler(
    new Request(`${OWN_ORIGIN}/admin/api/anything`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(method === "GET" ? {} : { body: "{}" }),
    })
  );
}

async function codeOf(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { error?: { code?: string } }).error?.code;
}

describe("withErrorHandler and a write made with the session", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "refuses a %s from an origin the app does not accept, before the handler runs",
    async method => {
      const response = await send(method, {
        cookie: await sessionCookie(),
        origin: OTHER_ORIGIN,
      });
      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(response.headers.get("x-request-id")).toBeTruthy();
      expect(ran).toBe(0);
    }
  );

  it.each([
    ["a Bearer token that is no key", "Bearer nx_live_not-a-key"],
    ["Basic credentials", "Basic dXNlcjpwYXNz"],
  ])(
    "refuses it with %s beside the session cookie too",
    async (_label, authorization) => {
      const response = await send("POST", {
        cookie: await sessionCookie(),
        authorization,
        origin: OTHER_ORIGIN,
      });
      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(ran).toBe(0);
    }
  );

  it("runs a handler that reads no session for the same write, and only one that says so", async () => {
    let reached = 0;
    const sessionless = withErrorHandler(
      async (_request: Request) => {
        reached += 1;
        return new Response(null, { status: 401 });
      },
      { readsNoSession: true }
    );
    const write = async () =>
      new Request(`${OWN_ORIGIN}/admin/api/anything`, {
        method: "POST",
        headers: { cookie: await sessionCookie(), origin: OTHER_ORIGIN },
      });
    expect((await sessionless(await write())).status).toBe(401);
    expect(reached).toBe(1);
    expect((await handler(await write())).status).toBe(403);
    expect(ran).toBe(0);
  });

  it("runs the handler for the same write from the app's own origin", async () => {
    const response = await send("POST", {
      cookie: await sessionCookie(),
      origin: OWN_ORIGIN,
    });
    expect(response.status).toBe(200);
    expect(ran).toBe(1);
  });

  it("runs the handler for a read from another origin, and a write with no session cookie", async () => {
    expect(
      (
        await send("GET", {
          cookie: await sessionCookie(),
          origin: OTHER_ORIGIN,
        })
      ).status
    ).toBe(200);
    expect(
      (
        await send("POST", {
          authorization: "Bearer nx_live_some-key",
          origin: OTHER_ORIGIN,
        })
      ).status
    ).toBe(200);
    expect(ran).toBe(2);
  });
});
