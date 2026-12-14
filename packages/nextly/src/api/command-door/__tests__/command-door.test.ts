/**
 * The command door's checks, in order, over the real credential service on
 * a memory credential store and the door's real limits on a memory limit
 * store, with the AI access level read from a meta stand-in.
 *
 * - Off, and the AI lock with Full stored: 404 for every verb and path under
 *   the door, before anything is started or read.
 * - Open: a browser request from another site is 403; a call with no bearer,
 *   or a cookie alone, is 401 with a bare bearer challenge; a chat-app pass
 *   is 401 with `invalid_token`; an expired one asks to be renewed.
 * - Only an authenticated call learns the door's shape: another path is 404,
 *   another verb 405, and `POST /command` is answered that no operation runs.
 * - The limits: per address before authentication, the failed-authentication
 *   wait, per credential and per person, each 429 with `Retry-After`, and
 *   503 whenever the limit store cannot answer.
 * - Every answer carries `Cache-Control: no-store` and no CORS header.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  credentialOf,
  memoryCliCredentialStore,
  signedIn,
} from "../../../auth/cli-credentials/__tests__/memory-store";
import { createCliCredentialService } from "../../../auth/cli-credentials/service";
import { signAccessToken } from "../../../auth/jwt/sign";
import { forgetAILock, recordAILock } from "../../../domains/ai/ai-switch";
import type { AIAccessLevel } from "../../../domains/ai/ai-contract";
import {
  COMMAND_DOOR_LIMIT_RULES,
  createCommandDoorLimits,
} from "../../../domains/limits/command-door-limits";
import {
  limitStoreUnavailable,
  type LimitStore,
} from "../../../domains/limits/limit-store";
import { createMemoryLimitStore } from "../../../domains/limits/memory-limit-store";
import { rateLimitClient } from "../../../plugins/routes/route-options";
import { createCommandDoor, type CommandDoorDeps } from "../route";

// A fixture signing key: long enough for HS256, plainly not a real one.
const SECRET = "fixture-".repeat(6);
const SITE = "https://site.example";
const CHAT_APP_PASS_ID = "ncc_00000000000000000000000000000c4a";

/** A limit store that answers nothing, as one whose database is away. */
const downStore: LimitStore = {
  shared: true,
  update: () => Promise.reject(limitStoreUnavailable("unreachable")),
  read: () => Promise.reject(limitStoreUnavailable("unreachable")),
  sweep: () => Promise.reject(limitStoreUnavailable("unreachable")),
};

interface Door {
  call(
    method: string,
    headers?: Record<string, string>,
    path?: string[]
  ): Promise<Response>;
  /** How many times the door asked for its dependencies. */
  started: () => number;
  signIn: string;
  pass: string;
  chatAppPass: string;
}

async function doorAt(
  level: AIAccessLevel,
  options: { store?: LimitStore } = {}
): Promise<Door> {
  const credentialStore = memoryCliCredentialStore();
  const credentials = createCliCredentialService({
    store: credentialStore,
    secret: SECRET,
  });
  const signIn = await signedIn(credentials, { userId: "u1", machine: null });
  const pass = await credentials.issueAgentPass({
    from: await credentialOf(credentials, signIn.accessToken),
    agentName: "an agent",
    machine: null,
  });
  if (!pass.ok) throw new Error("pass refused");
  // Nothing issues chat-app passes yet: a standing row of that purpose, and a
  // token signed for it, stand in for one the chat-app door will make, so
  // only the door it is for can refuse it.
  const now = Date.now();
  await credentialStore.insert({
    id: CHAT_APP_PASS_ID,
    purpose: "chat-app-pass",
    userId: "u1",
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
  const limits = createCommandDoorLimits({
    store: options.store ?? createMemoryLimitStore(),
    secret: SECRET,
    singleInstance: true,
    transactions: { transactionOpenInFlow: () => false },
    // The test names each client's address itself.
    clientAddress: request => request.headers.get("x-test-address"),
    clientOf: rateLimitClient,
  });
  let started = 0;
  const deps = (): Promise<CommandDoorDeps> => {
    started += 1;
    return Promise.resolve({
      meta: {
        getEntry: <T>() =>
          Promise.resolve({
            present: true as const,
            value: {
              changeId: "c1",
              level,
              changedAt: "2026-12-01T00:00:00.000Z",
              changedBy: null,
              via: "settings",
            } as T,
          }),
      },
      credentials,
      limits,
    });
  };
  const serve = createCommandDoor(deps);
  return {
    call: (method, headers = {}, path = ["command"]) =>
      serve(
        new Request(`${SITE}/api/${path.join("/")}`, {
          method,
          headers: { "x-test-address": "203.0.113.9", ...headers },
        }),
        path
      ),
    started: () => started,
    signIn: signIn.accessToken,
    pass: pass.accessToken,
    chatAppPass: await signAccessToken(
      { sub: "u1", cid: CHAT_APP_PASS_ID },
      SECRET,
      900,
      "chatAppPass"
    ),
  };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function errorOf(response: Response) {
  const body = (await response.json()) as {
    error?: { code?: string; message?: string };
  };
  return body.error ?? {};
}

/** Every header a CORS layer would set, on this answer. */
const corsHeaders = (response: Response) =>
  [...response.headers.keys()].filter(name =>
    name.startsWith("access-control-")
  );

beforeEach(() => {
  recordAILock({ environment: {} });
});

afterEach(() => {
  forgetAILock();
  vi.useRealTimers();
});

describe("the command door while it is shut", () => {
  it("answers 404 to every verb and path at Off, even with a valid token", async () => {
    const door = await doorAt("off");
    for (const method of ["POST", "GET", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      for (const path of [["command"], ["command", "discovery"]]) {
        const response = await door.call(method, bearer(door.signIn), path);
        expect(response.status, `${method} /${path.join("/")}`).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect((await errorOf(response)).message).toBe("Not found.");
      }
    }
  });

  it("answers 404 under NEXTLY_AI=off with Full stored, starting nothing", async () => {
    recordAILock({ environment: { NEXTLY_AI: "off" } });
    const door = await doorAt("full");
    const response = await door.call("POST", bearer(door.signIn));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(door.started()).toBe(0);
  });

  it('answers 404 under the config\'s ai: "off" with Full stored', async () => {
    recordAILock({ environment: {}, configuration: true });
    const door = await doorAt("full");
    expect((await door.call("POST", bearer(door.signIn))).status).toBe(404);
  });
});

describe("the command door while it is open", () => {
  it("refuses a browser request from another site with 403", async () => {
    const door = await doorAt("read-only");
    const browsers: Record<string, string>[] = [
      { origin: "https://elsewhere.example" },
      { origin: "null" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
    ];
    for (const headers of browsers) {
      const response = await door.call("POST", {
        ...bearer(door.signIn),
        ...headers,
      });
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect(corsHeaders(response)).toEqual([]);
    }
  });

  it("takes a request with no Origin, or the site's own, past the browser check", async () => {
    const door = await doorAt("read-only");
    const notBrowsersOfOtherSites: Record<string, string>[] = [
      {},
      { origin: SITE },
      { "sec-fetch-site": "same-origin" },
      { "sec-fetch-site": "none" },
    ];
    for (const headers of notBrowsersOfOtherSites) {
      const response = await door.call("POST", headers);
      expect(response.status, JSON.stringify(headers)).toBe(401);
    }
  });

  it("answers a call with no bearer, or a cookie alone, 401 with a bare bearer challenge", async () => {
    const door = await doorAt("full");
    const noBearer: Record<string, string>[] = [
      {},
      { cookie: `nextly_session=${door.signIn}` },
    ];
    for (const headers of noBearer) {
      const response = await door.call("POST", headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect((await errorOf(response)).code).toBe("AUTH_REQUIRED");
    }
  });

  it("refuses a chat-app pass and a token it never issued, 401 with invalid_token", async () => {
    const door = await doorAt("full");
    for (const token of [door.chatAppPass, "not-a-token"]) {
      const response = await door.call("POST", bearer(token));
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        'Bearer error="invalid_token"'
      );
      const text = await response.text();
      expect(text).not.toContain(token);
    }
  });

  it("asks for an expired token to be renewed", async () => {
    const door = await doorAt("full");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    const response = await door.call("POST", bearer(door.signIn));
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe("TOKEN_EXPIRED");
  });

  it("shows the door's shape only to an authenticated caller", async () => {
    const door = await doorAt("read-only");
    // Unauthenticated, a path beneath the door is refused as unauthenticated,
    // not answered as missing: the whole subtree is the door's.
    expect((await door.call("GET", {}, ["command", "discovery"])).status).toBe(
      401
    );
    for (const token of [door.signIn, door.pass]) {
      const run = await door.call("POST", bearer(token));
      expect(run.status).toBe(404);
      expect((await errorOf(run)).message).toBe(
        "No operation runs through this door."
      );
      const other = await door.call("GET", bearer(token));
      expect(other.status).toBe(405);
      expect(other.headers.get("allow")).toBe("POST");
      const beneath = await door.call("POST", bearer(token), [
        "command",
        "discovery",
      ]);
      expect(beneath.status).toBe(404);
      expect((await errorOf(beneath)).message).toBe("Not found.");
      for (const response of [run, other, beneath]) {
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    }
  });
});

describe("the command door's limits", () => {
  it("holds its built-in numbers", () => {
    expect(Object.fromEntries(COMMAND_DOOR_LIMIT_RULES)).toEqual({
      address: { type: "window", windows: [{ max: 300, perMs: 60_000 }] },
      unresolved: { type: "window", windows: [{ max: 3000, perMs: 60_000 }] },
      "failed-auth": {
        type: "backoff",
        free: 10,
        waitsMs: [
          1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000,
          512_000, 900_000,
        ],
        forgetAfterMs: 3_600_000,
      },
      credential: { type: "window", windows: [{ max: 120, perMs: 60_000 }] },
      person: { type: "window", windows: [{ max: 600, perMs: 60_000 }] },
    });
  });

  it("refuses an address's 301st call in a minute, before authentication, with Retry-After", async () => {
    const door = await doorAt("full");
    for (let i = 0; i < 300; i++) {
      expect((await door.call("POST")).status).toBe(401);
    }
    const refused = await door.call("POST", bearer(door.signIn));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    // Another address is counted apart.
    const other = await door.call("POST", { "x-test-address": "198.51.100.4" });
    expect(other.status).toBe(401);
  });

  it("makes an address wait after 10 refused tokens in a row, even with a valid one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const door = await doorAt("full");
    for (let i = 0; i < 9; i++) {
      expect((await door.call("POST", bearer(door.chatAppPass))).status).toBe(
        401
      );
    }
    // A call with no bearer is no authentication attempt, and counts nothing.
    expect((await door.call("POST")).status).toBe(401);
    expect((await door.call("POST", bearer(door.signIn))).status).toBe(404);
    expect((await door.call("POST", bearer(door.chatAppPass))).status).toBe(
      401
    );
    const waiting = await door.call("POST", bearer(door.signIn));
    expect(waiting.status).toBe(429);
    expect(waiting.headers.get("retry-after")).toBe("1");
    // Another address does not wait.
    expect(
      (
        await door.call("POST", {
          ...bearer(door.signIn),
          "x-test-address": "198.51.100.4",
        })
      ).status
    ).toBe(404);
    // The wait is over once its second has passed.
    vi.setSystemTime(Date.now() + 1_000);
    expect((await door.call("POST", bearer(door.signIn))).status).toBe(404);
  });

  // A person's 600 across credentials is held over two instances in
  // `domains/limits/__tests__/command-door-limits.integration.test.ts`.
  it("refuses a credential's 121st call in a minute, apart from the person's other credentials", async () => {
    const door = await doorAt("full");
    const fromAddress = (index: number) => ({
      // Spread over addresses, so the per-address limit never decides.
      "x-test-address": `198.51.100.${index % 200}`,
    });
    for (let i = 0; i < 120; i++) {
      const response = await door.call("POST", {
        ...bearer(door.signIn),
        ...fromAddress(i),
      });
      expect(response.status).toBe(404);
    }
    const spent = await door.call("POST", {
      ...bearer(door.signIn),
      ...fromAddress(120),
    });
    expect(spent.status).toBe(429);
    expect(Number(spent.headers.get("retry-after"))).toBeGreaterThan(0);
    // The pass is another credential of the same person: not yet spent.
    expect(
      (await door.call("POST", { ...bearer(door.pass), ...fromAddress(121) }))
        .status
    ).toBe(404);
  });

  it("fails closed with 503 when the limit store cannot answer, before authentication and after", async () => {
    const atOnce = await doorAt("full", { store: downStore });
    const refused = await atOnce.call("POST", bearer(atOnce.signIn));
    expect(refused.status).toBe(503);
    expect(refused.headers.get("cache-control")).toBe("no-store");

    // A store that answers the client's count and its wait, then goes away
    // before the caller's count.
    const memory = createMemoryLimitStore();
    let calls = 0;
    const goesAway: LimitStore = {
      shared: true,
      update: (keys, apply) =>
        ++calls > 2
          ? downStore.update(keys, apply)
          : memory.update(keys, apply),
      read: keys => (++calls > 2 ? downStore.read(keys) : memory.read(keys)),
      sweep: () => memory.sweep(),
    };
    const later = await doorAt("full", { store: goesAway });
    const afterAuth = await later.call("POST", bearer(later.signIn));
    expect(calls).toBe(3);
    expect(afterAuth.status).toBe(503);
  });
});
