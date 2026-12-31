/**
 * Setup in production: until the install has an administrator, creating one
 * needs the setup token. Driven through the real token module over an
 * in-memory `nextly_meta` row, so what is judged is the token rules the server
 * uses, and the handler's order: the token before the rate limit, then one
 * setup at a time.
 */
import { poolWaitTimeoutError } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useLoadedPasswordHasher } from "../../../di/password-digester";
import {
  resetPasswordPolicy,
  setMinPasswordLength,
  type PasswordHasher,
} from "../../password/policy";

import { claimFirstSetup } from "../../setup-token/setup-gate";
import {
  SETUP_TOKEN_ENV,
  SETUP_TOKEN_META_KEY,
  spendSetupToken,
  generateSetupToken,
  readSetupTokenRecord,
  replaceSetupToken,
  verifySetupToken,
  type SetupTokenMeta,
} from "../../setup-token/setup-token";
import {
  SETUP_BODY_DEADLINE_MS,
  SETUP_READS_AT_ONCE,
  handleSetup,
  handleSetupStatus,
  type SetupHandlerDeps,
} from "../setup";

const ORIGIN = "http://localhost:3000";
const SECRET = "test-secret-that-is-at-least-32-characters-long!";

function memoryMeta(): SetupTokenMeta & { rows: Map<string, string> } {
  const rows = new Map<string, string>();
  return {
    rows,
    async getEntry<T>(key: string) {
      const raw = rows.get(key);
      return raw === undefined
        ? { present: false as const }
        : { present: true as const, value: JSON.parse(raw) as T };
    },
    async insertIfAbsent(key, value) {
      if (!rows.has(key)) rows.set(key, JSON.stringify(value));
    },
    async compareAndSet(key, expected, next) {
      if (rows.get(key) !== JSON.stringify(expected)) return false;
      rows.set(key, JSON.stringify(next));
      return true;
    },
    async delete(key) {
      rows.delete(key);
    },
  };
}

/**
 * A production install with no administrator, and the token `nextly setup
 * token` made for it: a start makes none. None while the operator's variable
 * sets the token.
 */
async function productionInstall(env: Record<string, string | undefined> = {}) {
  const meta = memoryMeta();
  let administrator = false;
  const made = await replaceSetupToken({ meta, env });
  const token = made.kind === "printed" ? made.token : "";
  const createSuperAdmin = vi.fn(
    async (data: { email: string; name: string }) => {
      // Another setup's request can be in flight while this one creates.
      await new Promise(resolve => setTimeout(resolve, 5));
      administrator = true;
      return { id: "u1", email: data.email, name: data.name };
    }
  );
  const limitWithoutValidToken = vi.fn(async () => null as Response | null);
  const deps: SetupHandlerDeps = {
    secret: SECRET,
    isProduction: true,
    accessTokenTTL: 900,
    refreshTokenTTL: 604800,
    allowedOrigins: [ORIGIN],
    trustProxy: false,
    trustedProxyIps: [],
    hasAdministrator: async () => administrator,
    setupToken: {
      required: true,
      verify: presented =>
        verifySetupToken({
          presented,
          readRecord: () => readSetupTokenRecord(meta),
          env,
        }),
      confirm: presented =>
        verifySetupToken({
          presented,
          readRecord: () => readSetupTokenRecord(meta),
          env,
        }),
      spend: () => spendSetupToken(meta),
      claim: () => claimFirstSetup(meta),
    },
    createSuperAdmin,
    fetchSessionRoles: vi
      .fn()
      .mockResolvedValue({ roleIds: ["super-admin"], validUntil: undefined }),
    seedPermissions: vi.fn().mockResolvedValue(undefined),
    storeRefreshToken: vi.fn().mockResolvedValue(undefined),
    auditLog: { write: vi.fn().mockResolvedValue(undefined) },
    // The usage-data switch on an unlocked server, handed in so the shell's
    // own environment cannot change what setup sees.
    usageData: {
      start: async () => ({ startsOn: true, lockedBy: null }),
      save: async () => ({ undo: async () => {} }),
    },
  };
  return { meta, token, deps, createSuperAdmin, limitWithoutValidToken };
}

function setupRequest(
  setupToken?: unknown,
  extra: Record<string, unknown> = {}
): Request {
  return new Request(`${ORIGIN}/admin/api/auth/setup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      cookie: "nextly_csrf=csrf-test-token",
    },
    body: JSON.stringify({
      email: "owner@example.com",
      name: "Owner",
      password: "Str0ng-P@ssw0rd!",
      csrfToken: "csrf-test-token",
      ...(setupToken === undefined ? {} : { setupToken }),
      ...extra,
    }),
  });
}

describe("setup in production", () => {
  it.each([
    ["no token", undefined],
    ["a wrong token", "not-the-token"],
    ["a token of the wrong type", 42],
  ])("refuses %s alike, creating nothing", async (_, presented) => {
    const { deps, createSuperAdmin, limitWithoutValidToken } =
      await productionInstall();
    const res = await handleSetup(setupRequest(presented), deps, {
      limitWithoutValidToken,
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("SETUP_TOKEN_REQUIRED");
    // Where a token comes from: the command or the variable. Never the
    // server's output, which holds no token.
    expect(body.error.message).toContain("nextly setup token --reveal");
    expect(body.error.message).toContain("NEXTLY_SETUP_TOKEN");
    expect(body.error.message).not.toMatch(/server's output/);
    expect(createSuperAdmin).not.toHaveBeenCalled();
    expect(limitWithoutValidToken).toHaveBeenCalledTimes(1);
  });

  it("answers a wrong token 429 once the auth limit refuses it", async () => {
    const { deps, createSuperAdmin } = await productionInstall();
    const limited = new Response(null, { status: 429 });
    const res = await handleSetup(setupRequest("wrong"), deps, {
      limitWithoutValidToken: async () => limited,
    });
    expect(res.status).toBe(429);
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("creates the administrator with the valid token, without asking the limit, and spends the token", async () => {
    const { deps, token, meta, createSuperAdmin } = await productionInstall();
    const limitWithoutValidToken = vi.fn(
      async () => new Response(null, { status: 429 })
    );
    const res = await handleSetup(setupRequest(token), deps, {
      limitWithoutValidToken,
    });
    expect(res.status).toBe(201);
    expect(createSuperAdmin).toHaveBeenCalledTimes(1);
    expect(limitWithoutValidToken).not.toHaveBeenCalled();
    expect(meta.rows.has(SETUP_TOKEN_META_KEY)).toBe(false);
    // And the token never comes back in the response.
    expect(JSON.stringify(await res.json())).not.toContain(token);

    // Spent, the token is no longer valid: the next request is counted, and
    // with budget left it is told setup is complete.
    const counted = vi.fn(async () => null as Response | null);
    const again = await handleSetup(setupRequest(token), deps, {
      limitWithoutValidToken: counted,
    });
    expect(counted).toHaveBeenCalledTimes(1);
    expect(again.status).toBe(403);
    expect(
      ((await again.json()) as { error: { code: string } }).error.code
    ).toBe("SETUP_COMPLETE");
  });

  it("counts a request without a valid token before any work, even one setup would refuse as complete", async () => {
    const { deps } = await productionInstall();
    const hasAdministrator = vi.fn(async () => true);
    deps.hasAdministrator = hasAdministrator;
    const res = await handleSetup(setupRequest("not-the-token"), deps, {
      limitWithoutValidToken: async () => new Response(null, { status: 429 }),
    });
    expect(res.status).toBe(429);
    // Refused by the limit before the administrator was even looked up.
    expect(hasAdministrator).not.toHaveBeenCalled();
  });

  it("reads no more than a small body, counting a larger one unread, even with the valid token", async () => {
    const { deps, token, createSuperAdmin } = await productionInstall();
    const counted = vi.fn(async () => null as Response | null);
    const huge = setupRequest(token, { padding: "x".repeat(64 * 1024) });
    await expect(
      handleSetup(huge, deps, { limitWithoutValidToken: counted })
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    // Its token was never read, so it was counted like any other.
    expect(counted).toHaveBeenCalledTimes(1);
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("reads only so many setup bodies at once, refusing the next unread, and frees a slow one at the deadline", async () => {
    const { deps } = await productionInstall();
    /** A setup whose body starts and never finishes arriving. */
    const trickle = () =>
      new Request(`${ORIGIN}/admin/api/auth/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
          },
        }),
        duplex: "half",
      } as RequestInit);
    // A limiter that reads the body it is handed, as the auth limit does for
    // a client whose address is unknown: it must never wait on the client.
    const hooks = {
      limitWithoutValidToken: async (counted: Request) => {
        await counted.text();
        return null;
      },
    };
    vi.useFakeTimers();
    try {
      const slow = Array.from({ length: SETUP_READS_AT_ONCE }, () =>
        handleSetup(trickle(), deps, hooks).catch((error: unknown) => error)
      );
      await vi.advanceTimersByTimeAsync(0);

      // Every reading place is held: the next is refused before any read.
      const refused = await handleSetup(setupRequest("x"), deps, hooks);
      expect(refused.status).toBe(429);

      // At the deadline the slow bodies are cancelled, and their places free.
      await vi.advanceTimersByTimeAsync(SETUP_BODY_DEADLINE_MS);
      const ended = await Promise.all(slow);
      expect(ended).toHaveLength(SETUP_READS_AT_ONCE);
      for (const outcome of ended) {
        expect(outcome).toMatchObject({ code: "VALIDATION_ERROR" });
      }
      const after = await handleSetup(
        setupRequest("not-the-token"),
        deps,
        hooks
      );
      expect(after.status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    "trickles past the deadline",
    "streams past the size limit",
    "declares a length past the size limit",
  ] as const)("ends the client's upload of a body that %s", async how => {
    const { deps } = await productionInstall();
    // The client's own stream, watched: whether setup ended the upload is
    // whether this source was cancelled, not merely whether setup answered.
    let sourceCancelled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            how === "streams past the size limit"
              ? `{"padding":"${"x".repeat(40 * 1024)}`
              : "{"
          )
        );
      },
      cancel() {
        sourceCancelled = true;
      },
    });
    const request = new Request(`${ORIGIN}/admin/api/auth/setup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        ...(how === "declares a length past the size limit"
          ? { "Content-Length": String(64 * 1024) }
          : {}),
      },
      body: source,
      duplex: "half",
    } as RequestInit);
    vi.useFakeTimers();
    try {
      const settled = handleSetup(request, deps, {
        limitWithoutValidToken: async () => null,
      }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(SETUP_BODY_DEADLINE_MS);
      expect(await settled).toMatchObject({
        code:
          how === "trickles past the deadline"
            ? "VALIDATION_ERROR"
            : "PAYLOAD_TOO_LARGE",
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(sourceCancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a token replaced after it was judged, creating nothing", async () => {
    const { deps, token, meta, createSuperAdmin } = await productionInstall();
    // The operator replaces the leaked token while this request is between
    // its first judgement and its claim.
    const claim = deps.setupToken.claim;
    deps.setupToken.claim = async () => {
      await replaceSetupToken({ meta, env: {} });
      return claim();
    };
    const res = await handleSetup(setupRequest(token), deps, {
      limitWithoutValidToken: async () => null,
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "SETUP_TOKEN_REQUIRED"
    );
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("creates exactly one administrator when setups with the valid token race", async () => {
    const { deps, token, createSuperAdmin } = await productionInstall();
    const responses = await Promise.all(
      [1, 2, 3].map(() => handleSetup(setupRequest(token), deps))
    );
    const statuses = responses.map(r => r.status).sort();
    expect(statuses).toEqual([201, 403, 403]);
    expect(createSuperAdmin).toHaveBeenCalledTimes(1);
    for (const res of responses.filter(r => r.status === 403)) {
      expect(
        ((await res.json()) as { error: { code: string } }).error.code
      ).toBe("SETUP_COMPLETE");
    }
  });

  it("refuses a setup that claims only after another one finished", async () => {
    // It passed the first check while no administrator existed, and claims
    // after the other setup created one and released its claim.
    const { deps, token, createSuperAdmin } = await productionInstall();
    let checks = 0;
    const late: SetupHandlerDeps = {
      ...deps,
      hasAdministrator: async () => checks++ > 0,
    };
    const res = await handleSetup(setupRequest(token), late);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "SETUP_COMPLETE"
    );
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("opens with the operator's own token, and stays closed while it is weak", async () => {
    const value = generateSetupToken();
    const set = await productionInstall({ [SETUP_TOKEN_ENV]: value });
    expect((await handleSetup(setupRequest(value), set.deps)).status).toBe(201);

    const weak = await productionInstall({ [SETUP_TOKEN_ENV]: "short" });
    const res = await handleSetup(setupRequest("short"), weak.deps);
    expect(res.status).toBe(403);
    const body = (await res.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("SETUP_TOKEN_REQUIRED");
    expect(body.error.message).toMatch(/too weak/);
    expect(body.error.message).not.toContain("short");
    expect(weak.createSuperAdmin).not.toHaveBeenCalled();
  });

  it("tells the admin's setup form that a token is needed, and nothing about it", async () => {
    const { deps, token } = await productionInstall();
    const res = await handleSetupStatus(
      new Request(`${ORIGIN}/admin/api/auth/setup-status`),
      { ...deps, allowRegistration: false }
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      isSetup: false,
      requiresInitialUser: true,
      requiresSetupToken: true,
      allowRegistration: false,
      // Core's rule: 8 characters, and bcrypt's 72 bytes.
      passwordRule: { minLength: 8, maxBytes: 72 },
      usageData: { startsOn: true, lockedBy: null },
    });
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("tells the admin's forms the rule of the app's hasher and minimum", async () => {
    const { deps } = await productionInstall();
    const rule = async () => {
      const res = await handleSetupStatus(
        new Request(`${ORIGIN}/admin/api/auth/setup-status`),
        { ...deps, allowRegistration: false }
      );
      return ((await res.json()) as { passwordRule: unknown }).passwordRule;
    };
    const hasher = (reach: number | "unbounded"): PasswordHasher => ({
      name: "own",
      reach,
      hash: password => Promise.resolve(`own$${password}`),
      verify: (password, stored) =>
        Promise.resolve(stored === `own$${password}`),
    });
    try {
      setMinPasswordLength(12);
      useLoadedPasswordHasher(hasher("unbounded"));
      // A hasher that reads a password whole sets no byte limit.
      expect(await rule()).toEqual({ minLength: 12, maxBytes: null });
      useLoadedPasswordHasher(hasher(32));
      expect(await rule()).toEqual({ minLength: 12, maxBytes: 32 });
    } finally {
      resetPasswordPolicy();
    }
  });
});

describe("setup in development", () => {
  it("asks for no token", async () => {
    const { deps, createSuperAdmin } = await productionInstall();
    const dev: SetupHandlerDeps = {
      ...deps,
      isProduction: false,
      setupToken: { ...deps.setupToken, required: false },
    };
    expect((await handleSetup(setupRequest(), dev)).status).toBe(201);
    expect(createSuperAdmin).toHaveBeenCalledTimes(1);
  });

  describe("with the app's own password hasher", () => {
    /** An unbounded app hasher: it reads a password longer than bcrypt's 72 bytes whole. */
    const unbounded: PasswordHasher = {
      name: "unbounded",
      reach: "unbounded",
      hash: password => Promise.resolve(`own$${password}`),
      verify: (password, stored) =>
        Promise.resolve(stored === `own$${password}`),
    };
    /** 80 bytes: past bcrypt's 72. */
    const LONG = `Str0ng-P@ss-${"x".repeat(68)}`;
    afterEach(() => useLoadedPasswordHasher(undefined));

    async function devSetup(password: string) {
      const { deps, createSuperAdmin } = await productionInstall();
      const dev: SetupHandlerDeps = {
        ...deps,
        isProduction: false,
        setupToken: { ...deps.setupToken, required: false },
      };
      const res = await handleSetup(setupRequest(undefined, { password }), dev);
      return {
        status: res.status,
        created: createSuperAdmin.mock.calls.length,
      };
    }

    it("judges the first password by the hasher, which reads it whole", async () => {
      useLoadedPasswordHasher(unbounded);
      expect(await devSetup(LONG)).toEqual({ status: 201, created: 1 });
    });

    it("judges it by bcrypt's 72 bytes without one", async () => {
      // The control: the same password is refused where bcrypt hashes it.
      expect(await devSetup(LONG)).toEqual({ status: 400, created: 0 });
    });
  });
});

// Beside the gate tests for this file's harness: setup-status whose
// administrator lookup fails.
describe("setup-status while the database is busy", () => {
  it("answers DATABASE_BUSY with Retry-After", async () => {
    const { deps } = await productionInstall();
    // What the adapters raise for a request that waited out its bound for a
    // connection, reaching the handler unconverted.
    deps.hasAdministrator = async () => {
      throw poolWaitTimeoutError(15000);
    };

    const res = await handleSetupStatus(
      new Request(`${ORIGIN}/admin/api/auth/setup-status`),
      { ...deps, allowRegistration: false }
    );

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("DATABASE_BUSY");
  });

  it("still answers any other failure as the 503 it was, with no retry hint", async () => {
    const { deps } = await productionInstall();
    deps.hasAdministrator = async () => {
      throw new Error("socket hang up");
    };

    const res = await handleSetupStatus(
      new Request(`${ORIGIN}/admin/api/auth/setup-status`),
      { ...deps, allowRegistration: false }
    );

    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBeNull();
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
  });
});
