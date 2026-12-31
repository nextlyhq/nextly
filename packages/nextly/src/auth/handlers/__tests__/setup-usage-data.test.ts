/**
 * The "Share anonymous usage data" choice on the first-admin screen, as the
 * setup routes handle it: setup-status tells the screen where the switch
 * starts, and setup stores the choice when the account is made.
 *
 * The order is the property. Setup is a public route, so the choice is
 * stored only after every refusal (setup already done, a cross-site request,
 * a wrong token, a bad body, a lost claim) and before the account is
 * created: a refused setup never changes a live site's switch, and a choice
 * that cannot be stored fails setup with no account made, so an on-screen
 * "no" is never lost behind an account that exists.
 */
import { describe, expect, it, vi } from "vitest";

import {
  handleSetup,
  handleSetupStatus,
  type SetupHandlerDeps,
  type SetupUsageData,
} from "../setup";

const ORIGIN = "http://localhost:3000";
const SECRET = "test-secret-that-is-at-least-32-characters-long!";

/** An install with no administrator, each step it takes written down in order. */
function install(
  options: {
    administrator?: boolean;
    claim?: boolean;
    /** The administrator appears while this setup waits for its claim. */
    administratorUnderClaim?: boolean;
    tokenRequired?: boolean;
    confirm?: "valid" | "invalid";
    save?: () => Promise<void>;
    /** What creating the account does instead of making it. */
    create?: "throws" | "lost-the-race" | "commits-then-throws";
    /** The first token check's verdict, where setup needs a token. */
    verify?: "valid" | "invalid";
  } = {}
) {
  const steps: string[] = [];
  let administrator = options.administrator ?? false;
  const usageData: SetupUsageData & {
    save: ReturnType<typeof vi.fn<SetupUsageData["save"]>>;
  } = {
    start: vi.fn(async () => ({
      startsOn: false,
      lockedBy: "DO_NOT_TRACK" as const,
    })),
    save: vi.fn<SetupUsageData["save"]>(async requested => {
      steps.push(`save:${String(requested)}`);
      await options.save?.();
      return {
        undo: async () => {
          steps.push("undo");
        },
      };
    }),
  };
  const createSuperAdmin = vi.fn(
    async (data: { email: string; name: string }) => {
      steps.push("create");
      if (options.create === "throws") {
        throw new Error("the address is already taken");
      }
      if (options.create === "lost-the-race") return null;
      if (options.create === "commits-then-throws") {
        // The account and its role are committed, then a later step fails.
        administrator = true;
        throw new Error("the database went away while seeding");
      }
      administrator = true;
      return { id: "u1", email: data.email, name: data.name };
    }
  );
  const release = vi.fn(async () => {
    steps.push("release");
  });
  const deps: SetupHandlerDeps = {
    secret: SECRET,
    isProduction: false,
    accessTokenTTL: 900,
    refreshTokenTTL: 604800,
    allowedOrigins: [ORIGIN],
    trustProxy: false,
    trustedProxyIps: [],
    hasAdministrator: async () => administrator,
    setupToken: {
      required: options.tokenRequired ?? false,
      verify: async () => options.verify ?? "valid",
      confirm: async () => options.confirm ?? "valid",
      spend: async () => {
        steps.push("spend");
      },
      claim: async () => {
        if (options.claim === false) return null;
        if (options.administratorUnderClaim) administrator = true;
        return { release };
      },
    },
    createSuperAdmin,
    fetchSessionRoles: vi
      .fn()
      .mockResolvedValue({ roleIds: ["super-admin"], validUntil: undefined }),
    seedPermissions: vi.fn().mockResolvedValue(undefined),
    storeRefreshToken: vi.fn().mockResolvedValue(undefined),
    auditLog: { write: vi.fn().mockResolvedValue(undefined) },
    usageData,
  };
  return { deps, steps, usageData, createSuperAdmin, release };
}

function setupRequest(
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}
): Request {
  return new Request(`${ORIGIN}/admin/api/auth/setup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      cookie: "nextly_csrf=csrf-test-token",
      ...headers,
    },
    body: JSON.stringify({
      email: "owner@example.com",
      name: "Owner",
      password: "Str0ng-P@ssw0rd!",
      csrfToken: "csrf-test-token",
      ...extra,
    }),
  });
}

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("setup-status and the usage data switch", () => {
  it("tells the screen where the switch starts and what locks it, before setup", async () => {
    const { deps, usageData } = install();
    const res = await handleSetupStatus(new Request(`${ORIGIN}/x`), {
      ...deps,
      allowRegistration: false,
    });
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.usageData).toEqual({
      startsOn: false,
      lockedBy: "DO_NOT_TRACK",
    });
    expect(usageData.start).toHaveBeenCalledTimes(1);
  });

  it("says nothing about it once setup is done", async () => {
    const { deps, usageData } = install({ administrator: true });
    const res = await handleSetupStatus(new Request(`${ORIGIN}/x`), {
      ...deps,
      allowRegistration: false,
    });
    const data = (await res.json()) as Record<string, unknown>;
    expect(data).not.toHaveProperty("usageData");
    expect(usageData.start).not.toHaveBeenCalled();
  });
});

describe("setup stores the usage data choice", () => {
  it.each([
    ["an untick", false],
    ["a tick", true],
  ])(
    "stores %s after the claim's checks and before the account",
    async (_, share) => {
      const { deps, steps } = install();
      const res = await handleSetup(
        setupRequest({ shareUsageData: share }),
        deps
      );
      expect(res.status).toBe(201);
      expect(steps).toEqual([`save:${share}`, "create", "spend", "release"]);
    }
  );

  it("hands on no choice when the screen sent none", async () => {
    const { deps, usageData } = install();
    const res = await handleSetup(setupRequest(), deps);
    expect(res.status).toBe(201);
    expect(usageData.save).toHaveBeenCalledWith(undefined);
  });

  it("puts the choice back when the account cannot be made", async () => {
    const { deps, steps } = install({ create: "throws" });
    await expect(
      handleSetup(setupRequest({ shareUsageData: false }), deps)
    ).rejects.toThrow("the address is already taken");
    expect(steps).toEqual(["save:false", "create", "undo", "release"]);
  });

  it("keeps the choice when the account was made before a later step failed", async () => {
    const { deps, steps } = install({ create: "commits-then-throws" });
    await expect(
      handleSetup(setupRequest({ shareUsageData: false }), deps)
    ).rejects.toThrow("the database went away while seeding");
    // An administrator exists, made with this choice: nothing is taken back.
    expect(steps).toEqual(["save:false", "create", "release"]);
  });

  it("stores nothing when the setup token is refused at the first check", async () => {
    const { deps, usageData, createSuperAdmin } = install({
      tokenRequired: true,
      verify: "invalid",
    });
    const res = await handleSetup(
      setupRequest({ shareUsageData: false, setupToken: "wrong" }),
      deps,
      { limitWithoutValidToken: async () => null }
    );
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("SETUP_TOKEN_REQUIRED");
    expect(usageData.save).not.toHaveBeenCalled();
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("stores nothing when the request is rate-limited", async () => {
    const { deps, usageData, createSuperAdmin } = install({
      tokenRequired: true,
      verify: "invalid",
    });
    const res = await handleSetup(
      setupRequest({ shareUsageData: false, setupToken: "wrong" }),
      deps,
      {
        limitWithoutValidToken: async () => new Response(null, { status: 429 }),
      }
    );
    expect(res.status).toBe(429);
    expect(usageData.save).not.toHaveBeenCalled();
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("puts the choice back when another setup made the administrator first", async () => {
    const { deps, steps } = install({ create: "lost-the-race" });
    const res = await handleSetup(setupRequest({ shareUsageData: true }), deps);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("SETUP_COMPLETE");
    expect(steps).toEqual(["save:true", "create", "undo", "release"]);
  });

  it("refuses a choice that is not a boolean, storing and creating nothing", async () => {
    const { deps, usageData, createSuperAdmin } = install();
    const res = await handleSetup(setupRequest({ shareUsageData: "no" }), deps);
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: {
        code: string;
        requestId?: string;
        data?: { errors?: Array<{ path: string }> };
      };
    };
    // The canonical validation refusal: its code, a request id, and the field.
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.requestId).toEqual(expect.any(String));
    expect(body.error.data?.errors?.[0]?.path).toBe("shareUsageData");
    expect(usageData.save).not.toHaveBeenCalled();
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it.each([
    ["setup is already done", { administrator: true }, {}, {}, 403],
    [
      "the request comes from another site",
      {},
      {},
      { Origin: "https://elsewhere.example" },
      403,
    ],
    ["the password is weak", {}, { password: "short" }, {}, 400],
    ["another setup holds the claim", { claim: false }, {}, {}, 403],
    [
      "the administrator appeared under the claim",
      { administratorUnderClaim: true },
      {},
      {},
      403,
    ],
    [
      "the setup token no longer opens setup",
      { tokenRequired: true, confirm: "invalid" as const },
      { setupToken: "t" },
      {},
      403,
    ],
  ])("stores nothing when %s", async (_, options, extra, headers, status) => {
    const { deps, usageData, createSuperAdmin } = install(options);
    const res = await handleSetup(
      setupRequest({ shareUsageData: false, ...extra }, headers),
      deps
    );
    expect(res.status).toBe(status);
    expect(usageData.save).not.toHaveBeenCalled();
    expect(createSuperAdmin).not.toHaveBeenCalled();
  });

  it("fails setup with no account when the choice cannot be stored", async () => {
    const { deps, steps, createSuperAdmin, release } = install({
      save: () => Promise.reject(new Error("database is gone")),
    });
    const res = await handleSetup(
      setupRequest({ shareUsageData: false }),
      deps
    );
    expect(res.status).toBe(503);
    expect(createSuperAdmin).not.toHaveBeenCalled();
    // The claim is given back, so setup can be tried again.
    expect(release).toHaveBeenCalledTimes(1);
    expect(steps).toEqual(["save:false", "release"]);
  });
});
