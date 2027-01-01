/**
 * The rules of sign-in that need no database: where it is served, the two
 * metadata documents, what an authorize request may say, what a person may
 * allow and what the site's AI access setting leaves of it, how an answer
 * goes back to an app, and that sign-in is served only with every part it
 * needs.
 */
import type { PluginContext, PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { AI_APPS_PAGE, AI_GROUP } from "../../admin/contract";
import { buildMcpPlugin } from "../../plugin";
import { SECRET_DATA_MAX_BYTES, SIGN_IN_REQUEST_BUDGET } from "../limits";
import {
  connectState,
  connectStateOf,
  isPassingRefusal,
  mayConnect,
  type MayConnectReader,
} from "../sign-in/access";
import { signInAddress } from "../sign-in/address";
import { problemPage, returnToApp, tokenError } from "../sign-in/answers";
import {
  readAuthorizeRequest,
  REQUEST_ERRORS,
} from "../sign-in/authorize-request";
import {
  CEILING_SCHEMA,
  isWithinLevel,
  MAX_CEILING_COLLECTIONS,
} from "../sign-in/ceiling";
import {
  authorizationServerMetadata,
  endpointChallenge,
  protectedResourceMetadata,
} from "../sign-in/metadata";
import {
  completeSignInParts,
  SHIPPED_SIGN_IN_PARTS,
  type SignInParts,
} from "../sign-in/parts";
import { keptRequest } from "../sign-in/kept-request";
import { signInRoutes } from "../sign-in/routes";
import { levelAsked, scopeOfLevel } from "../sign-in/scopes";

const RESOURCE = "https://cms.example.com/admin/api/mcp";
const ISSUER = "https://cms.example.com";
const CLIENT_ID = "https://chat.example.net/oauth/client.json";
const REDIRECT = "https://chat.example.net/callback";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/** Parts that are all there; none is called here. */
const everyPart: SignInParts = {
  recorder: {
    record: async () => undefined,
    stands: async () => true,
    renewed: async () => "first",
    ended: async () => true,
    endAll: async () => [],
    endBeyondMost: async () => [],
    lastShown: async () => null,
    discard: async () => undefined,
  },
  aiAccess: async () => ({ level: "drafts", paused: false }),
  mayConnect: async () => true,
  consentPage: "/admin/connect",
  fetchDocument: async () => ({ outcome: "unreachable" }),
  storageHosts: () => [],
};

describe("the addresses of sign-in", () => {
  it("have no request limit of their own, which one caller could keep used up for everyone", () => {
    const routes = signInRoutes("/mcp", {
      parts: everyPart,
      allowedHosts: [],
      address: () => null,
    });
    expect(routes.map(route => route.path)).toContain("/mcp/oauth/authorize");
    for (const route of routes) {
      expect(route.rateLimit, route.path).toBeUndefined();
    }
  });
});

describe("the page a person allows an app on", () => {
  it("comes with sign-in's parts alone, drawn by itself where nobody may frame it, and is told where the endpoint is", () => {
    const admin = (parts: Partial<SignInParts>) =>
      buildMcpPlugin({ enabled: true, path: "/agents" }, parts).contributes
        ?.admin;
    expect(admin(everyPart)).toEqual({
      settingsGroups: [{ ...AI_GROUP }],
      settingsPages: [{ ...AI_APPS_PAGE, group: AI_GROUP.id }],
      pages: [
        {
          path: "connect",
          component: "@nextlyhq/plugin-mcp/admin#ConsentPage",
          section: "none",
          frame: "solo",
          forbidsFraming: true,
        },
      ],
      clientConfig: { endpoint: "/agents" },
    });
    expect(admin(SHIPPED_SIGN_IN_PARTS)).toBeUndefined();
  });
});

describe("the job that forgets apps nobody uses", () => {
  it("comes with sign-in, and runs each night", () => {
    const { jobs, schedules } =
      buildMcpPlugin({ enabled: true }, everyPart).whenAllowed?.aiAppPasses
        ?.contributes ?? {};
    expect(jobs).toHaveLength(1);
    expect(schedules).toMatchObject([{ cron: "@daily", job: jobs?.[0]?.slug }]);
  });
});

describe("the switch", () => {
  it("is on with every part", () => {
    expect(completeSignInParts(everyPart)).toBe(everyPart);
  });

  it.each(Object.keys(everyPart) as (keyof SignInParts)[])(
    "is off without %s",
    part => {
      const { [part]: _missing, ...rest } = everyPart;
      expect(completeSignInParts(rest)).toBeNull();
    }
  );

  it("is off in what ships", () => {
    expect(completeSignInParts(SHIPPED_SIGN_IN_PARTS)).toBeNull();
  });
});

describe("where sign-in is served", () => {
  it("reads the issuer and the door's path from the audience core made", () => {
    expect(signInAddress(RESOURCE)).toEqual({
      issuer: ISSUER,
      resource: RESOURCE,
      doorPath: "/admin/api/mcp",
    });
  });

  it("is nowhere on a site with no configured address", () => {
    expect(signInAddress(null)).toBeNull();
  });

  it("is nowhere over http, but on this computer", () => {
    expect(signInAddress("http://cms.example.com/admin/api/mcp")).toBeNull();
    expect(signInAddress("http://localhost:3000/admin/api/mcp")).toMatchObject({
      issuer: "http://localhost:3000",
    });
  });
});

describe("the metadata", () => {
  const address = signInAddress(RESOURCE);
  if (address === null) throw new Error("the fixture has an address");

  it("of the protected resource holds these fields and no other", () => {
    expect(protectedResourceMetadata(address)).toEqual({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ["read", "drafts"],
      bearer_methods_supported: ["header"],
      resource_name: "Nextly",
      resource_documentation: "https://nextlyhq.com/docs/plugins/mcp",
    });
  });

  it("is what the endpoint's challenge names, at the site's root, and a bad credential is told no more than that", () => {
    const where = `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/admin/api/mcp", scope="read drafts"`;
    expect(endpointChallenge(address, "none")).toBe(where);
    expect(endpointChallenge(address, "invalid")).toBe(
      `${where}, error="invalid_token"`
    );
  });

  it("of the authorization server holds these fields and no other", () => {
    // Whole, so a registration or revocation address that isn't served can't
    // be named, nor `plain`, nor a way for a client to authenticate.
    expect(authorizationServerMetadata(address)).toEqual({
      issuer: ISSUER,
      authorization_endpoint: `${RESOURCE}/oauth/authorize`,
      token_endpoint: `${RESOURCE}/oauth/token`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["read", "drafts", "offline_access"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      service_documentation: "https://nextlyhq.com/docs/plugins/mcp",
    });
  });
});

describe("an authorize request", () => {
  const whole: Record<string, string> = {
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    state: "abc.123",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "read drafts offline_access",
  };
  const site = {
    resource: RESOURCE,
    siteHosts: new Set(["cms.example.com"]),
  };
  /** The request with `changes` made; undefined takes a parameter out. */
  const read = (
    changes: Record<string, string | undefined> = {},
    ...twice: [string, string][]
  ) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...whole, ...changes })) {
      if (value !== undefined) params.append(name, value);
    }
    for (const [name, value] of twice) params.append(name, value);
    return readAuthorizeRequest(params, site);
  };

  it("is read whole when nothing is wrong with it", () => {
    expect(read()).toEqual({
      ok: true,
      request: {
        clientId: CLIENT_ID,
        redirectUri: REDIRECT,
        state: "abc.123",
        asked: { ok: true, codeChallenge: CHALLENGE, level: "draft" },
      },
    });
  });

  it("may leave out state and scope, and then asks to read", () => {
    expect(read({ state: undefined, scope: undefined })).toMatchObject({
      request: { state: null, asked: { ok: true, level: "read" } },
    });
  });

  it.each([
    ["no client ID", { client_id: undefined }, "client-id-missing"],
    [
      "a client ID on this site",
      { client_id: "https://cms.example.com/uploads/app.json" },
      "client-id-this-site",
    ],
    ["no return address", { redirect_uri: undefined }, "redirect-uri-missing"],
    [
      "an app link to return to",
      { redirect_uri: "cursor://callback" },
      "redirect-uri-app-link",
    ],
    ["a state outside plain ASCII", { state: "é" }, "state"],
    ["a state with a line break", { state: "a\nb" }, "state"],
    ["a state too long to keep", { state: "a".repeat(1_000) }, "state"],
  ])("with %s is for the person, not the app", (_what, changes, reason) => {
    expect(read(changes)).toMatchObject({ ok: false, reason });
  });

  it.each([
    [["client_id", CLIENT_ID], "client-id-repeated"],
    [["redirect_uri", REDIRECT], "redirect-uri-repeated"],
    [["state", "abc.123"], "state"],
  ] as [[string, string], string][])(
    "that sends %j a second time is for the person",
    (again, reason) => {
      expect(read({}, again)).toMatchObject({ ok: false, reason });
    }
  );

  it.each([
    ["no response type", { response_type: undefined }, "invalid_request"],
    [
      "another response type",
      { response_type: "token" },
      "unsupported_response_type",
    ],
    ["no challenge", { code_challenge: undefined }, "invalid_request"],
    [
      "a plain challenge",
      { code_challenge_method: "plain" },
      "invalid_request",
    ],
    // Without a method the standard reads the challenge as plain.
    [
      "a challenge with no method",
      { code_challenge_method: undefined },
      "invalid_request",
    ],
    [
      "a challenge of the wrong length",
      { code_challenge: CHALLENGE.slice(1) },
      "invalid_request",
    ],
    ["no resource", { resource: undefined }, "invalid_target"],
    [
      "another site's resource",
      { resource: "https://other.example.com/admin/api/mcp" },
      "invalid_target",
    ],
    [
      "a resource with a trailing slash",
      { resource: `${RESOURCE}/` },
      "invalid_target",
    ],
    ["a scope there is none of", { scope: "read publish" }, "invalid_scope"],
  ])("with %s carries the app's own error", (_what, changes, error) => {
    expect(read(changes)).toMatchObject({
      ok: true,
      request: { redirectUri: REDIRECT, asked: { ok: false, error } },
    });
  });

  it("carries an error for a challenge sent twice", () => {
    expect(read({}, ["code_challenge", CHALLENGE])).toMatchObject({
      request: { asked: { ok: false, error: "invalid_request" } },
    });
  });

  it.each(['a b "c" \\d', "s".repeat(600)])(
    "gives back a state such as %j unchanged",
    state => {
      expect(read({ state })).toMatchObject({ ok: true, request: { state } });
    }
  );

  it("takes a state up to what core keeps beside the rest of the request, and no more", () => {
    // Measured beside the longest id a person can have.
    const person = "u".repeat(SIGN_IN_REQUEST_BUDGET.userId);
    const keptBytes = (state: string) => {
      const reading = read({ state });
      return reading.ok
        ? Buffer.byteLength(
            JSON.stringify(keptRequest(reading.request, person)),
            "utf8"
          )
        : null;
    };
    const room = SECRET_DATA_MAX_BYTES - (keptBytes("s") ?? 0) + 1;
    expect(room).toBeGreaterThan(SIGN_IN_REQUEST_BUDGET.state);
    expect(keptBytes("s".repeat(room))).toBe(SECRET_DATA_MAX_BYTES);
    expect(read({ state: "s".repeat(room + 1) })).toMatchObject({
      ok: false,
      reason: "state",
    });
    // A quote takes two bytes once it is kept.
    expect(read({ state: '"'.repeat(room) })).toMatchObject({ ok: false });
  });

  it("fits what core keeps at its longest, with a challenge or an error", () => {
    const longest = {
      clientId: "c".repeat(SIGN_IN_REQUEST_BUDGET.clientId),
      redirectUri: "r".repeat(SIGN_IN_REQUEST_BUDGET.redirectUri),
      state: "s".repeat(SIGN_IN_REQUEST_BUDGET.state),
    };
    const person = "u".repeat(SIGN_IN_REQUEST_BUDGET.userId);
    const asks = [
      { ok: true, codeChallenge: CHALLENGE, level: "draft" } as const,
      ...REQUEST_ERRORS.map(error => ({ ok: false, error }) as const),
    ];
    for (const asked of asks) {
      const kept = JSON.stringify(keptRequest({ ...longest, asked }, person));
      expect(Buffer.byteLength(kept, "utf8")).toBeLessThanOrEqual(
        SECRET_DATA_MAX_BYTES
      );
    }
  });
});

describe("the scopes", () => {
  it.each([
    [undefined, "read"],
    ["read", "read"],
    ["offline_access", "read"],
    ["drafts", "draft"],
    ["read  drafts", "draft"],
    ["READ", null],
    ["read admin", null],
    [`read ${" ".repeat(SIGN_IN_REQUEST_BUDGET.scope)}`, null],
  ])("%j asks for %j", (scope, level) => {
    expect(levelAsked(scope)).toBe(level);
  });

  it("name a level the same way back, without offline_access", () => {
    expect(scopeOfLevel("read")).toBe("read");
    expect(scopeOfLevel("draft")).toBe("read drafts");
  });
});

describe("the site's AI access setting", () => {
  it.each([
    ["read-only", { open: true, highestLevel: "read" }],
    ["drafts", { open: true, highestLevel: "draft" }],
    // An app never gets more than drafts.
    ["full", { open: true, highestLevel: "draft" }],
    ["off", { open: false, reason: "off" }],
  ])("at %s", (level, state) => {
    expect(connectStateOf({ level, paused: false })).toEqual(state);
  });

  it("says paused, not off, while agents are paused", () => {
    // As core answers it: the level is off for as long as the pause lasts.
    expect(connectStateOf({ level: "off", paused: true })).toEqual({
      open: false,
      reason: "paused",
    });
    // And an answer that contradicts itself still lets nobody in.
    expect(connectStateOf({ level: "full", paused: true })).toEqual({
      open: false,
      reason: "paused",
    });
  });

  it.each([
    [
      "a level this version doesn't know",
      { level: "everything", paused: false },
    ],
    ["a level that names a property", { level: "constructor", paused: false }],
    ["no level", { paused: false }],
    ["no word on a pause", { level: "full" }],
    ["a pause that isn't yes or no", { level: "full", paused: "no" }],
    ["nothing", undefined],
  ])("counts as off with %s", (_what, answer) => {
    expect(connectStateOf(answer)).toEqual({ open: false, reason: "off" });
  });

  it("is open to nobody when it can't be read, which isn't called off, and the log says so", async () => {
    const warn = vi.fn();
    const ctx = { logger: { warn } } as unknown as PluginContext;
    expect(
      await connectState(ctx, async () => {
        throw new Error("no answer");
      })
    ).toEqual({ open: false, reason: "unread" });
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("who may connect an app", () => {
  const warn = vi.fn();
  const ctx = { logger: { warn } } as unknown as PluginRouteContext;
  const request = new Request(ISSUER);

  it("is core's answer for the person the request is signed in as", async () => {
    const ask = vi.fn(async () => true);
    expect(await mayConnect(ctx, request, ask)).toBe(true);
    expect(ask).toHaveBeenCalledWith(ctx, request);
    expect(await mayConnect(ctx, request, async () => false)).toBe(false);
  });

  it("is nobody while the site can't say, which is no answer about them, and the log tells", async () => {
    warn.mockClear();
    const unread = async () => {
      throw new Error("no answer");
    };
    expect(await mayConnect(ctx, request, unread)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("is nobody by an answer that isn't a plain yes", async () => {
    const odd = (async () => "no") as unknown as MayConnectReader;
    expect(await mayConnect(ctx, request, odd)).toBe(false);
  });
});

describe("a refusal of core's", () => {
  it.each(["ai-access-off", "person-not-allowed"] as const)(
    "passes, as %s: the connection stands",
    reason => {
      expect(isPassingRefusal(reason)).toBe(true);
    }
  );

  it.each(["invalid", "expired", "revoked", "reused", "account"] as const)(
    "is for good, as %j",
    reason => {
      expect(isPassingRefusal(reason)).toBe(false);
    }
  );
});

describe("a token request told to wait", () => {
  it.each([
    ["temporarily_unavailable", undefined, 503, "60"],
    ["too_many_requests", 12_001, 429, "13"],
    // Never 0, which would mean at once.
    ["too_many_requests", 0, 429, "1"],
  ] as const)("%s after %s ms", (error, wait, status, retryAfter) => {
    const answer = tokenError(error, wait);
    expect(answer.status).toBe(status);
    expect(answer.headers.get("retry-after")).toBe(retryAfter);
  });

  it("isn't, for an error waiting won't cure", () => {
    expect(tokenError("invalid_grant").headers.has("retry-after")).toBe(false);
  });
});

describe("what a person allows", () => {
  const slugs = (count: number) =>
    Array.from({ length: count }, (_, index) => `c${index}`);

  it.each([
    [{ level: "draft", collections: ["posts", "site-settings", "a_b"] }],
    [{ level: "read", collections: slugs(MAX_CEILING_COLLECTIONS) }],
    [{ level: "read", collections: ["a".repeat(50)] }],
  ])("takes %j unchanged", ceiling => {
    expect(CEILING_SCHEMA.parse(ceiling)).toEqual(ceiling);
  });

  it.each([
    ["no level", { collections: ["posts"] }],
    ["another level", { level: "full", collections: ["posts"] }],
    ["no word on which collections", { level: "read" }],
    ["no collection at all", { level: "read", collections: [] }],
    ["one named twice", { level: "read", collections: ["posts", "posts"] }],
    ["one that is no slug", { level: "read", collections: ["Posts"] }],
    ["a slug too long", { level: "read", collections: ["a".repeat(51)] }],
    [
      "one more than the most",
      { level: "read", collections: slugs(MAX_CEILING_COLLECTIONS + 1) },
    ],
    [
      "anything beside the two",
      { level: "read", collections: ["posts"], operations: ["x"] },
    ],
  ])("refuses %s", (_what, ceiling) => {
    expect(CEILING_SCHEMA.safeParse(ceiling).success).toBe(false);
  });

  it("is held to the highest level offered", () => {
    expect(isWithinLevel("read", "read")).toBe(true);
    expect(isWithinLevel("draft", "draft")).toBe(true);
    expect(isWithinLevel("draft", "read")).toBe(false);
  });
});

describe("an answer to an app", () => {
  it("carries the code, the state and the issuer", () => {
    const to = returnToApp(
      { redirectUri: REDIRECT, state: "a+b/c=&d" },
      { code: "the-code" },
      ISSUER
    );
    const url = new URL(to);
    expect(to.startsWith(`${REDIRECT}?`)).toBe(true);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      code: "the-code",
      state: "a+b/c=&d",
      iss: ISSUER,
    });
  });

  it("carries the issuer with an error too, and no state when none was sent", () => {
    const to = returnToApp(
      { redirectUri: REDIRECT, state: null },
      { error: "access_denied" },
      ISSUER
    );
    expect(Object.fromEntries(new URL(to).searchParams)).toEqual({
      error: "access_denied",
      iss: ISSUER,
    });
  });

  it("keeps the return address as written, its own query included", () => {
    const own = "http://127.0.0.1:33418/cb?from=a%20b";
    const to = returnToApp(
      { redirectUri: own, state: null },
      { code: "x" },
      ISSUER
    );
    expect(to.startsWith(`${own}&code=x`)).toBe(true);
  });
});

describe("the page for a request that can't go on", () => {
  it("shows its message as text, runs nothing, and is neither kept nor framed", async () => {
    const page = problemPage(400, `<script>"x"</script> & more`);
    const html = await page.text();
    expect(html).toContain(
      "&lt;script&gt;&quot;x&quot;&lt;/script&gt; &amp; more"
    );
    expect(html).not.toContain("<script>");
    expect(page.headers.get("content-security-policy")).toContain(
      "default-src 'none'"
    );
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'"
    );
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
