/**
 * The command line's sign-in routes, through their handlers: who may call
 * each step, what the command line and the pages are answered, what the
 * sign-in audit trail records, and that a revoked sign-in is refused at its
 * next call. The services underneath are the real ones over memory stores.
 */
import { createHash, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { memoryCliCredentialStore } from "../../auth/cli-credentials/__tests__/memory-store";
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../auth/cli-credentials/service";
import { memoryCliSignInRequestStore } from "../../auth/cli-sign-in/__tests__/memory-request-store";
import { createCliSignInService } from "../../auth/cli-sign-in/service";
import type { AuthContext } from "../../auth/middleware";
import { AuthHookRegistry } from "../../auth/pipeline/hooks";
import { RateLimiter } from "../../auth/middleware/rate-limiter";
import { SlidingWindowMemoryStore } from "../../auth/middleware/sliding-window-store";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import type { AuditEvent } from "../../domains/audit/audit-log-writer";
import { CLI_SIGN_IN_CODE_ENTRY_LIMIT } from "../../domains/limits/cli-sign-in-code-entry";
import { NextlyError } from "../../errors/nextly-error";
import type { PluginContext } from "../../plugins/plugin-context";
import {
  createCliSignInHandlers,
  dispatchCliSignIn,
  runAfterLoginHooks,
  type CliSignInHandlers,
} from "../cli-sign-in";

const site = "https://site.example";
const secret = "fixture-".repeat(6);
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const redirectUri = "http://127.0.0.1:49152/callback";
const state = "state-of-the-command-line-0123";

let audit: AuditEvent[];
/** The people the plugins' afterLogin hooks were told of, in order. */
let afterLogins: string[];
/** The afterLogin hooks and the audit rows, in the order they happened. */
let happened: string[];
/** What the afterLogin hooks do: note the person, or throw. */
let afterLogin: (userId: string) => Promise<void>;
/** Whose location headers the site reads. */
let sources: { vercel: boolean; cloudflare: boolean };
let phoneOn: boolean;
/** How the routes find the approver's email, shown by the command line. */
let emailLookup: (userId: string) => Promise<string | null>;
let credentials: CliCredentialService;
let handlers: CliSignInHandlers;
/** The AI access level in force, and the lock holding it at Off. */
let aiState: { level: AIAccessLevel; lockedBy: string | null };

beforeEach(() => {
  audit = [];
  afterLogins = [];
  happened = [];
  afterLogin = async userId => {
    afterLogins.push(userId);
    happened.push(`afterLogin ${userId}`);
  };
  sources = { vercel: false, cloudflare: false };
  phoneOn = true;
  aiState = { level: "full", lockedBy: null };
  emailLookup = async userId => `${userId}@example.com`;
  credentials = createCliCredentialService({
    store: memoryCliCredentialStore(),
    secret,
  });
  const signIns = createCliSignInService({
    store: memoryCliSignInRequestStore(),
    credentials,
    secret,
    phoneSignInAllowed: () => phoneOn,
  });
  const deps = {
    signIns,
    credentials,
    auditLog: {
      write: async (event: AuditEvent) => {
        audit.push(event);
        happened.push(event.kind);
      },
    },
    codeEntryLimiter: new RateLimiter(new SlidingWindowMemoryStore()),
    aiAccess: async () => aiState,
    proxyTrust: { trustProxy: false, trustedProxyIps: [] },
    get placeSources() {
      return sources;
    },
    allowedOrigins: [],
    emailOf: (userId: string) => emailLookup(userId),
    afterLogin: (userId: string) => afterLogin(userId),
    // A session for `x-person`, an API key for `x-key`, else no one.
    authenticate: async (request: Request): Promise<AuthContext> => {
      const person = request.headers.get("x-person");
      const key = request.headers.get("x-key");
      if (person) {
        return {
          userId: person,
          permissions: [],
          roles: [],
          authMethod: "session",
        } as AuthContext;
      }
      if (key) {
        return {
          userId: key,
          permissions: [],
          roles: [],
          authMethod: "api-key",
        } as AuthContext;
      }
      throw NextlyError.authRequired();
    },
  };
  handlers = createCliSignInHandlers(async () => deps);
});

/** A request to a route, from the command line or from a page. */
function call(
  method: string,
  routeParams: Record<string, string>,
  init: {
    verb?: string;
    body?: unknown;
    person?: string;
    key?: string;
    origin?: string;
    bearer?: string;
    /** The address's query, as `?page=2&limit=1`. */
    query?: string;
    /** Any other headers the request carries. */
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...init.headers,
  };
  if (init.person) headers["x-person"] = init.person;
  if (init.key) headers["x-key"] = init.key;
  if (init.origin) headers.origin = init.origin;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  const request = new Request(
    `${site}/admin/api/cli-sign-in${init.query ?? ""}`,
    {
      method: init.verb ?? "POST",
      headers,
      body: init.verb === "GET" ? undefined : JSON.stringify(init.body ?? {}),
    }
  );
  return dispatchCliSignIn(handlers, request, method, routeParams);
}

/** The page's own request: the signed-in person, from the site. */
const page = (person = "user-1") => ({ person, origin: site });

async function json(response: Response) {
  return (await response.json()) as Record<string, unknown> & {
    error?: { code: string; message: string; data?: Record<string, unknown> };
  };
}

/**
 * The pass an agent-pass answer issued: a stored credential is made, so it
 * comes in the mutation envelope, `{ message, item }`, and nothing beside it.
 */
async function issuedPass(response: Response) {
  const body = await json(response);
  expect(body).toEqual({
    message: expect.any(String),
    item: expect.any(Object),
  });
  return body.item as Record<string, unknown>;
}

async function startBrowser(headers: Record<string, string> = {}) {
  const response = await call(
    "startBrowserSignIn",
    {},
    {
      headers,
      body: {
        codeChallenge: challenge,
        redirectUri,
        state,
        machine: "laptop",
        system: "macOS",
      },
    }
  );
  expect(response.status).toBe(201);
  return (await json(response)) as { requestId: string; page: string };
}

async function signedInThroughTheBrowser(person = "user-1") {
  const { requestId } = await startBrowser();
  const approved = await json(
    await call("approveBrowserSignIn", { requestId }, page(person))
  );
  const code =
    new URL(String(approved.redirect)).searchParams.get("code") ?? "";
  const finished = await json(
    await call(
      "exchangeBrowserSignIn",
      { requestId },
      { body: { code, codeVerifier: verifier } }
    )
  );
  return finished as {
    status: string;
    accessToken: string;
    refreshToken: string;
    credentialId: string;
  };
}

/** Location headers a requester sets for itself, as a host would. */
const SPOOFED_PLACE = {
  "x-vercel-ip-city": "Paris",
  "x-vercel-ip-country": "FR",
  "cf-ipcity": "Lahore",
  "cf-ipcountry": "PK",
};

/** The place the browser sign-in page shows for a start carrying `headers`. */
async function placeShownFor(headers: Record<string, string>) {
  const { requestId } = await startBrowser(headers);
  const shown = await json(
    await call(
      "describeBrowserSignIn",
      { requestId },
      { ...page(), verb: "GET" }
    )
  );
  return shown.place;
}

describe("the place a sign-in page shows", () => {
  it("is unknown on a site neither on Vercel nor behind Cloudflare, whatever headers the requester sets", async () => {
    expect(await placeShownFor(SPOOFED_PLACE)).toBeNull();
  });

  it("is Vercel's on Vercel, and Cloudflare's where the site declares it", async () => {
    sources = { vercel: true, cloudflare: false };
    expect(await placeShownFor(SPOOFED_PLACE)).toBe("Paris, FR");
    sources = { vercel: false, cloudflare: true };
    expect(await placeShownFor(SPOOFED_PLACE)).toBe("Lahore, PK");
  });
});

describe("the plugins' afterLogin hooks on a finished sign-in", () => {
  it("run once for the person a browser sign-in signed in, before the success is recorded", async () => {
    const finished = await signedInThroughTheBrowser("user-2");
    expect(finished.status).toBe("signed-in");
    expect(afterLogins).toEqual(["user-2"]);
    expect(happened).toEqual(["afterLogin user-2", "login-succeeded"]);
  });

  it("run once for a phone sign-in, and not while its poll still waits", async () => {
    const started = await json(
      await call(
        "startPhoneSignIn",
        {},
        { body: { machine: "server", system: "Linux" } }
      )
    );
    const pollToken = String(started.pollToken);
    await call("pollPhoneSignIn", {}, { body: { pollToken } });
    expect(afterLogins).toEqual([]);
    await call(
      "approvePhoneSignIn",
      {},
      { ...page(), body: { code: String(started.userCode) } }
    );
    const finished = await json(
      await call("pollPhoneSignIn", {}, { body: { pollToken } })
    );
    expect(finished.status).toBe("signed-in");
    expect(afterLogins).toEqual(["user-1"]);
  });

  it("do not run for a finish that signs no one in", async () => {
    const { requestId } = await startBrowser();
    await call("approveBrowserSignIn", { requestId }, page());
    const response = await call(
      "exchangeBrowserSignIn",
      { requestId },
      { body: { code: "x".repeat(43), codeVerifier: verifier } }
    );
    expect(response.status).toBe(403);
    expect(afterLogins).toEqual([]);
  });

  it("only notify: a hook that throws leaves the sign-in standing and recorded", async () => {
    afterLogin = async () => {
      throw new Error("the notifier is down");
    };
    const finished = await signedInThroughTheBrowser();
    expect(finished.status).toBe("signed-in");
    expect(
      await credentials.verify(finished.accessToken, "command")
    ).toMatchObject({ ok: true });
    expect(audit).toEqual([
      expect.objectContaining({
        kind: "login-succeeded",
        actorUserId: "user-1",
        metadata: { strategy: "cli-browser" },
      }),
    ]);
  });
});

describe("running the plugins' afterLogin hooks", () => {
  const pluginCtx = {} as PluginContext;
  const stored = {
    id: "user-1",
    email: "ada@example.com",
    name: "Ada",
    image: null,
    isActive: true,
  };

  it("hands each hook the account as stored, with the plugin's context", async () => {
    const told: unknown[] = [];
    const authHooks = new AuthHookRegistry();
    authHooks.add({
      afterLogin: (user, ctx) => {
        told.push({ user, ctx });
      },
    });
    await runAfterLoginHooks(
      { authHooks, pluginCtx, findUserById: async () => stored },
      "user-1"
    );
    expect(told).toEqual([
      {
        user: {
          id: "user-1",
          email: "ada@example.com",
          name: "Ada",
          image: null,
        },
        ctx: pluginCtx,
      },
    ]);
  });

  it("tells no hook of an account no longer there, and reads none with no hooks", async () => {
    const told: unknown[] = [];
    const authHooks = new AuthHookRegistry();
    authHooks.add({ afterLogin: user => void told.push(user) });
    await runAfterLoginHooks(
      { authHooks, pluginCtx, findUserById: async () => null },
      "user-1"
    );
    expect(told).toEqual([]);
    let read = false;
    await runAfterLoginHooks(
      {
        authHooks: new AuthHookRegistry(),
        pluginCtx,
        findUserById: async () => {
          read = true;
          return stored;
        },
      },
      "user-1"
    );
    expect(read).toBe(false);
  });
});

describe("a browser sign-in through the routes", () => {
  it("starts from the command line, is approved on the page, and finishes with tokens recorded as cli-browser", async () => {
    const { requestId, page: pagePath } = await startBrowser();
    expect(pagePath).toBe(`/admin/cli-sign-in?request=${requestId}`);

    const shown = await json(
      await call(
        "describeBrowserSignIn",
        { requestId },
        { ...page(), verb: "GET" }
      )
    );
    expect(shown).toMatchObject({
      flow: "browser",
      machine: "laptop",
      system: "macOS",
      place: null,
    });

    const finished = await signedInThroughTheBrowserFrom(requestId);
    expect(finished.status).toBe("signed-in");
    expect(finished.email).toBe("user-1@example.com");
    expect(
      await credentials.verify(finished.accessToken, "command")
    ).toMatchObject({
      ok: true,
      credential: { userId: "user-1" },
    });
    expect(audit).toEqual([
      expect.objectContaining({
        kind: "login-succeeded",
        actorUserId: "user-1",
        metadata: { strategy: "cli-browser" },
      }),
    ]);
    expect(JSON.stringify(audit)).not.toContain(finished.accessToken);
    expect(JSON.stringify(audit)).not.toContain(finished.refreshToken);
  });

  it("records a failed finish naming no one", async () => {
    const { requestId } = await startBrowser();
    await call("approveBrowserSignIn", { requestId }, page());
    const response = await call(
      "exchangeBrowserSignIn",
      { requestId },
      {
        body: { code: "x".repeat(43), codeVerifier: verifier },
      }
    );
    expect(response.status).toBe(403);
    expect(audit).toEqual([
      expect.objectContaining({
        kind: "login-failed",
        metadata: { strategy: "cli-browser", reason: "strategy-fail" },
      }),
    ]);
    expect(audit[0]?.actorUserId).toBeUndefined();
  });

  it("cannot be approved with an API key", async () => {
    const { requestId } = await startBrowser();
    const response = await call(
      "approveBrowserSignIn",
      { requestId },
      { key: "key-1", origin: site }
    );
    expect(response.status).toBe(403);
    expect((await json(response)).error?.message).toMatch(
      /only a signed-in person/i
    );
  });

  it("cannot be approved from another site's page with the person's cookie", async () => {
    const { requestId } = await startBrowser();
    const response = await call(
      "approveBrowserSignIn",
      { requestId },
      {
        person: "user-1",
        origin: "https://evil.example",
      }
    );
    expect(response.status).toBe(403);
    expect((await json(response)).error?.code).toBe("CSRF_FAILED");
  });

  it("cannot be shown or approved by no one", async () => {
    const { requestId } = await startBrowser();
    expect(
      (await call("approveBrowserSignIn", { requestId }, { origin: site }))
        .status
    ).toBe(401);
  });

  it("refuses a start whose redirect leaves this machine", async () => {
    const response = await call(
      "startBrowserSignIn",
      {},
      {
        body: {
          codeChallenge: challenge,
          redirectUri: "http://evil.example:49152/cb",
          state,
        },
      }
    );
    expect(response.status).toBe(400);
  });
});

/** Approve and exchange a browser sign-in already started. */
async function signedInThroughTheBrowserFrom(requestId: string) {
  const approved = await json(
    await call("approveBrowserSignIn", { requestId }, page())
  );
  const code =
    new URL(String(approved.redirect)).searchParams.get("code") ?? "";
  return (await json(
    await call(
      "exchangeBrowserSignIn",
      { requestId },
      { body: { code, codeVerifier: verifier } }
    )
  )) as {
    status: string;
    accessToken: string;
    refreshToken: string;
    email: string | null;
  };
}

describe("the approver's email, looked up once the sign-in is made", () => {
  // Shown by the command line only: a failed lookup must not cost it the
  // tokens just issued, which no retry could fetch again.
  beforeEach(() => {
    emailLookup = async () => {
      throw new Error("the users read lost its connection");
    };
  });

  it("is left out, and the browser sign-in still hands over its tokens, when the lookup fails", async () => {
    const { requestId } = await startBrowser();
    const finished = await signedInThroughTheBrowserFrom(requestId);
    expect(finished.status).toBe("signed-in");
    expect(finished.email).toBeNull();
    expect(
      await credentials.verify(finished.accessToken, "command")
    ).toMatchObject({ ok: true });
  });

  it("is left out, and the phone sign-in's poll still hands over its tokens, when the lookup fails", async () => {
    const started = await json(
      await call(
        "startPhoneSignIn",
        {},
        { body: { machine: "server", system: "Linux" } }
      )
    );
    await call(
      "approvePhoneSignIn",
      {},
      { ...page(), body: { code: String(started.userCode) } }
    );
    const finished = await json(
      await call(
        "pollPhoneSignIn",
        {},
        { body: { pollToken: started.pollToken } }
      )
    );
    expect(finished.status).toBe("signed-in");
    expect(finished.email).toBeNull();
    expect(
      await credentials.verify(String(finished.accessToken), "command")
    ).toMatchObject({ ok: true });
  });
});

describe("what every sign-in route answers", () => {
  // Answers carry tokens, a poll token or a sign-in's state: none may be
  // kept by a browser or proxy cache, whether it signed in, waited or
  // refused.
  it.each([
    [
      "a phone sign-in's start",
      () =>
        call("startPhoneSignIn", {}, { body: { machine: "m", system: "s" } }),
    ],
    [
      "a poll still waiting",
      async () => {
        const started = await json(
          await call(
            "startPhoneSignIn",
            {},
            { body: { machine: "m", system: "s" } }
          )
        );
        return call(
          "pollPhoneSignIn",
          {},
          { body: { pollToken: started.pollToken } }
        );
      },
    ],
    [
      "a refused renewal",
      () =>
        call("renewCliSignIn", {}, { body: { refreshToken: "not-a-token" } }),
    ],
    [
      "a browser sign-in's start",
      () =>
        call(
          "startBrowserSignIn",
          {},
          {
            body: {
              codeChallenge: "c".repeat(43),
              redirectUri: "http://127.0.0.1:49152/callback",
              state: "s".repeat(24),
              machine: "m",
              system: "s",
            },
          }
        ),
    ],
  ])("marks %s as never to be cached", async (_case, answer) => {
    const response = await answer();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it("refuses a body larger than any sign-in step takes, however its fields read", async () => {
    // Fields a step ignores still had to be read: the body itself is bounded.
    const response = await call(
      "startPhoneSignIn",
      {},
      {
        body: { machine: "m", system: "s", padding: "x".repeat(100_000) },
      }
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(await json(response))).toContain("too_large");
  });
});

describe("a phone sign-in through the routes", () => {
  async function startPhone() {
    const response = await call(
      "startPhoneSignIn",
      {},
      { body: { machine: "server", system: "Linux" } }
    );
    return { status: response.status, body: await json(response) };
  }

  it("shows the code to compare, is approved, and finishes with tokens recorded as cli-phone", async () => {
    const started = await startPhone();
    expect(started.status).toBe(201);
    const userCode = String(started.body.userCode);
    expect(started.body.page).toBe("/admin/cli-sign-in/code");
    expect(started.body.pageWithCode).toBe(
      `/admin/cli-sign-in/code?code=${userCode}`
    );

    const pending = await json(
      await call(
        "pollPhoneSignIn",
        {},
        { body: { pollToken: started.body.pollToken } }
      )
    );
    expect(pending).toEqual({ status: "pending" });
    expect(audit).toEqual([]);

    const found = await json(
      await call(
        "findPhoneSignIn",
        {},
        { ...page(), body: { code: userCode.toLowerCase() } }
      )
    );
    expect(found).toMatchObject({
      flow: "phone",
      userCode,
      machine: "server",
      system: "Linux",
    });

    expect(
      (
        await call(
          "approvePhoneSignIn",
          {},
          { ...page(), body: { code: userCode } }
        )
      ).status
    ).toBe(200);
    const finished = await json(
      await call(
        "pollPhoneSignIn",
        {},
        { body: { pollToken: started.body.pollToken } }
      )
    );
    expect(finished.status).toBe("signed-in");
    expect(finished.email).toBe("user-1@example.com");
    expect(audit).toEqual([
      expect.objectContaining({
        kind: "login-succeeded",
        metadata: { strategy: "cli-phone" },
      }),
    ]);
  });

  it("refuses a person past the limit on entering codes, saying when to try again", async () => {
    await startPhone();
    for (let i = 0; i < CLI_SIGN_IN_CODE_ENTRY_LIMIT.perPerson; i++) {
      const wrong = await call(
        "findPhoneSignIn",
        {},
        { ...page(), body: { code: "BCDF-GHJK" } }
      );
      expect(wrong.status).toBe(404);
    }
    const refused = await call(
      "findPhoneSignIn",
      {},
      { ...page(), body: { code: "BCDF-GHJK" } }
    );
    expect(refused.status).toBe(429);
    expect((await json(refused)).error?.data).toMatchObject({
      retryAfterSeconds: expect.any(Number),
    });
  });

  it("is refused, and says so, when the configuration turns it off", async () => {
    phoneOn = false;
    const started = await startPhone();
    expect(started.status).toBe(409);
    expect(started.body.error?.message).toMatch(/phone sign-in is turned off/i);
  });

  it("tells the command line a sign-in turned off while it waited", async () => {
    const started = await startPhone();
    phoneOn = false;
    expect(
      await json(
        await call(
          "pollPhoneSignIn",
          {},
          { body: { pollToken: started.body.pollToken } }
        )
      )
    ).toEqual({ status: "phone-sign-in-off" });
  });
});

describe("signing out and the person's list", () => {
  it("signs the command line out on the site: its token is refused afterwards", async () => {
    const signedIn = await signedInThroughTheBrowser();
    const response = await call(
      "signOutCli",
      {},
      { bearer: signedIn.accessToken }
    );
    expect(response.status).toBe(200);
    expect(
      await credentials.verify(signedIn.accessToken, "command")
    ).toMatchObject({ ok: false });
    expect(
      (
        await call(
          "renewCliSignIn",
          {},
          { body: { refreshToken: signedIn.refreshToken } }
        )
      ).status
    ).toBe(401);
  });

  it("refuses to sign out without the command line's own token", async () => {
    expect((await call("signOutCli", {})).status).toBe(401);
    expect(
      (await call("signOutCli", {}, { bearer: "not-a-token" })).status
    ).toBe(401);
  });

  it("renews a sign-in with its refresh token", async () => {
    const signedIn = await signedInThroughTheBrowser();
    const renewed = await json(
      await call(
        "renewCliSignIn",
        {},
        { body: { refreshToken: signedIn.refreshToken } }
      )
    );
    expect(renewed.status).toBe("signed-in");
    expect(renewed.refreshToken).not.toBe(signedIn.refreshToken);
  });

  it("lists the person's sign-ins, and Revoke refuses the next call at once", async () => {
    const signedIn = await signedInThroughTheBrowser();
    const listed = await json(
      await call("listCliSignIns", {}, { ...page(), verb: "GET" })
    );
    expect(listed.items).toEqual([
      expect.objectContaining({
        credentialId: signedIn.credentialId,
        kind: "cli-sign-in",
        machine: "laptop",
      }),
    ]);

    const revoked = await call(
      "revokeCliSignIn",
      { credentialId: signedIn.credentialId },
      { ...page(), verb: "DELETE" }
    );
    expect(revoked.status).toBe(200);
    expect(
      await credentials.verify(signedIn.accessToken, "command")
    ).toMatchObject({
      ok: false,
      reason: "revoked",
    });
  });

  it("answers another person's sign-in as missing, and leaves it standing", async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    const response = await call(
      "revokeCliSignIn",
      { credentialId: signedIn.credentialId },
      { ...page("user-2"), verb: "DELETE" }
    );
    expect(response.status).toBe(404);
    expect(
      await credentials.verify(signedIn.accessToken, "command")
    ).toMatchObject({ ok: true });
  });

  it("lists a page at a time, newest first, leaving out what has ended", async () => {
    const made: string[] = [];
    for (const machine of ["first", "second", "third"]) {
      const signedIn = await credentials.signIn({ userId: "user-1", machine });
      if (!signedIn.ok) throw new Error(signedIn.reason);
      made.push(signedIn.credentialId);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const revoked = await credentials.signIn({
      userId: "user-1",
      machine: "x",
    });
    if (!revoked.ok) throw new Error(revoked.reason);
    await credentials.revoke(
      { credentialId: revoked.credentialId, userId: "user-1" },
      "revoked"
    );

    const listed = await json(
      await call(
        "listCliSignIns",
        {},
        { ...page(), verb: "GET", query: "?page=2&limit=1" }
      )
    );
    expect(
      (listed.items as Array<{ credentialId: string }>).map(
        item => item.credentialId
      )
    ).toEqual([made[1]]);
    expect(listed.meta).toEqual({
      total: 3,
      page: 2,
      limit: 1,
      totalPages: 3,
      hasNext: true,
      hasPrev: true,
    });
  });

  it.each([
    ["a page before the first", "?page=0"],
    ["a limit past the most a page holds", "?limit=1000"],
    ["a page that is not a number", "?page=two"],
  ])("refuses %s", async (_case, query) => {
    expect(
      (await call("listCliSignIns", {}, { ...page(), verb: "GET", query }))
        .status
    ).toBe(400);
  });

  it("is a signed-in person's alone: an API key lists nothing", async () => {
    expect(
      (await call("listCliSignIns", {}, { key: "key-1", verb: "GET" })).status
    ).toBe(403);
  });
});

describe("a person's own command line sign-in while AI access is Off", () => {
  it("is made, renewed, let in at the command door and signed out as at any level", async () => {
    aiState = { level: "off", lockedBy: null };
    const signedIn = await signedInThroughTheBrowser("user-1");
    const renewed = await call(
      "renewCliSignIn",
      {},
      { body: { refreshToken: signedIn.refreshToken } }
    );
    expect(renewed.status).toBe(200);
    const { accessToken } = await json(renewed);
    expect(
      await credentials.verify(String(accessToken), "command")
    ).toMatchObject({
      ok: true,
      credential: { purpose: "cli-sign-in", userId: "user-1" },
    });
    expect(
      (await call("signOutCli", {}, { bearer: String(accessToken) })).status
    ).toBe(200);
    expect(await credentials.listFor("user-1")).toEqual([]);
  });
});

describe("an agent pass made from the command line's sign-in", () => {
  /** Ask for a pass with `bearer`, for an agent the body describes. */
  const askForPass = (bearer: string | undefined, body: unknown = {}) =>
    call("issueAgentPass", {}, { bearer, body });

  it("is issued from a person's own sign-in, labelled with the agent, and runs at the command door as an agent pass", async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    const response = await askForPass(signedIn.accessToken, {
      agentName: "Claude Code",
      machine: "build-box",
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const issued = await issuedPass(response);
    expect(issued).toMatchObject({
      kind: "agent-pass",
      agentName: "Claude Code",
      machine: "build-box",
    });
    const verified = await credentials.verify(
      String(issued.accessToken),
      "command"
    );
    expect(verified).toMatchObject({
      ok: true,
      credential: {
        credentialId: issued.credentialId,
        purpose: "agent-pass",
        userId: "user-1",
        parentId: signedIn.credentialId,
        agentName: "Claude Code",
        machine: "build-box",
      },
    });
  });

  it('names an agent that gave no name "an agent", and keeps the sign-in\'s machine when none is given', async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    const issued = await issuedPass(
      await askForPass(signedIn.accessToken, { agentName: "   " })
    );
    expect(issued.agentName).toBe("an agent");
    // The browser sign-in was started on "laptop".
    expect(issued.machine).toBe("laptop");
    const verified = await credentials.verify(
      String(issued.accessToken),
      "command"
    );
    // The row keeps what it was given: no name.
    expect(verified).toMatchObject({
      ok: true,
      credential: { agentName: null },
    });
  });

  it.each([
    ["Off", { level: "off", lockedBy: null }, "Settings › AI › Access"],
    [
      "held Off by NEXTLY_AI=off",
      { level: "off", lockedBy: "NEXTLY_AI=off" },
      "`NEXTLY_AI=off`",
    ],
    [
      'held Off by the config\'s ai: "off"',
      { level: "off", lockedBy: 'ai: "off"' },
      '`ai: "off"`',
    ],
  ] as const)(
    "is refused while AI access is %s, naming the switch, and nothing is made",
    async (_case, state, named) => {
      const signedIn = await signedInThroughTheBrowser("user-1");
      const before = await credentials.listFor("user-1");
      aiState = state;
      const response = await askForPass(signedIn.accessToken, {
        agentName: "Claude Code",
      });
      expect(response.status).toBe(403);
      const body = await json(response);
      expect(body.error?.code).toBe("AGENT_PASS_AI_ACCESS_OFF");
      expect(body.error?.message).toContain(named);
      expect(JSON.stringify(body)).not.toContain(signedIn.accessToken);
      expect(await credentials.listFor("user-1")).toEqual(before);
    }
  );

  it("made before AI access was turned Off, is still the credential its token names", async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    const pass = await issuedPass(await askForPass(signedIn.accessToken));
    aiState = { level: "off", lockedBy: null };
    // The command door judges the level on each call; the credential stands.
    expect(
      await credentials.verify(String(pass.accessToken), "command")
    ).toMatchObject({ ok: true, credential: { purpose: "agent-pass" } });
    expect(
      (await credentials.listFor("user-1")).map(held => held.credentialId)
    ).toContain(pass.credentialId);
  });

  it("is refused to a pass, to no token, and to a token that is not one", async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    const pass = await issuedPass(await askForPass(signedIn.accessToken));
    const fromPass = await askForPass(String(pass.accessToken));
    expect(fromPass.status).toBe(403);
    expect((await askForPass(undefined)).status).toBe(401);
    expect((await askForPass("not-a-token")).status).toBe(401);
    // Only the first pass was made.
    expect(
      (await credentials.listFor("user-1")).filter(
        held => held.purpose === "agent-pass"
      )
    ).toHaveLength(1);
  });

  it("is refused once the sign-in it would come from is revoked", async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    await call("signOutCli", {}, { bearer: signedIn.accessToken });
    expect((await askForPass(signedIn.accessToken)).status).toBe(401);
  });

  it("refuses a name that is too long or carries control characters", async () => {
    const signedIn = await signedInThroughTheBrowser("user-1");
    for (const agentName of ["x".repeat(101), "Claude\nCode"]) {
      expect(
        (await askForPass(signedIn.accessToken, { agentName })).status
      ).toBe(400);
    }
  });
});
