/**
 * The command door's checks, in order, over the real credential service on
 * a memory credential store and the door's real limits on a memory limit
 * store, with the AI access level read from a meta stand-in.
 *
 * - Off, and the AI lock with Full stored: 404 for every verb and path under
 *   the door, before anything is started or read.
 * - Open: a browser request from another site is 403; a call with no bearer,
 *   or a cookie alone, is 401 with a bare bearer challenge; an AI-app pass
 *   is 401 with `invalid_token`; an expired one asks to be renewed.
 * - Only an authenticated call learns the door's shape: another path is 404,
 *   another verb 405, and `POST /command` runs the operation its body names.
 * - An API key is a caller too, judged by API key authentication; a refused
 *   key counts toward the failed-authentication wait.
 * - The body is parsed at the boundary; an operation without the `site` door
 *   gets the very answer an unknown ID gets; one with it runs through the
 *   run path and is answered with its outcome.
 * - A plan's body is the second form: 2 to 20 operations, the cap answered
 *   before any is looked up; one without the `site` door makes the whole plan
 *   an unknown ID's not-found, and a read is refused with its place in the
 *   error's data alone. Each operation of a plan's answer states what it
 *   declares that a person's question reads: content, and its permission.
 *   An API key's plan holding a page-only operation, and an agent's holding
 *   an act kept for a person, are refused whole, nothing run.
 * - The limits: per address before authentication, the failed-authentication
 *   wait, per credential and per person, each 429 with `Retry-After`, and
 *   503 whenever the limit store cannot answer.
 * - Every answer carries `Cache-Control: no-store` and no CORS header.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  credentialOf,
  memoryCliCredentialStore,
  signedIn,
} from "../../../auth/cli-credentials/__tests__/memory-store";
import {
  askedBy,
  CLIENT as AI_APP_CLIENT,
  EXCHANGE as AI_APP_EXCHANGE,
  PLUGIN,
} from "../../../auth/cli-credentials/__tests__/ai-app-client";
import { createCliCredentialService } from "../../../auth/cli-credentials/service";
import { createErrorResponse } from "../../../auth/middleware/error-response";
import { forgetAILock, recordAILock } from "../../../domains/ai/ai-switch";
import { memoryChangeLimit } from "../../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import type { AIAccessLevel } from "../../../domains/ai/ai-contract";
import type { StartDataRun } from "../../../domains/data/runs/data-runs";
import {
  COMMAND_DOOR_LIMIT_RULES,
  createCommandDoorLimits,
} from "../../../domains/limits/command-door-limits";
import {
  limitStoreUnavailable,
  type LimitStore,
} from "../../../domains/limits/limit-store";
import { createMemoryLimitStore } from "../../../domains/limits/memory-limit-store";
import type { ApprovalRequests } from "../../../domains/agent-access/approvals/approval-requests";
import {
  readOperation,
  writeOperation,
} from "../../../operations/__tests__/fixtures";
import { FIXTURE_POSTS } from "../../../operations/__tests__/local-door-fixtures";
import {
  queuedStubRun,
  STUB_EXPORT,
  stubExportOperation,
} from "../../../operations/__tests__/long-run-fixtures";
import { JOBS_OPERATIONS } from "../../../operations/core/jobs";
import type {
  OperationDefinition,
  OperationSite,
} from "../../../operations/definition";
import {
  assembleOperationList,
  type OperationListSources,
} from "../../../operations/list";
import type { OperationRunRecord } from "../../../operations/long/runs";
import type { OperationRunRow } from "../../../operations/run/activity";
import { rateLimitClient } from "../../../plugins/routes/route-options";
import type { CommandDoorApiKey } from "../authenticate";
import { createCommandDoor, type CommandDoorDeps } from "../route";
import type { SiteEnvironment } from "../../../domains/environments/environments";

// A fixture signing key: long enough for HS256, plainly not a real one.
const SECRET = "fixture-".repeat(6);
const SITE = "https://site.example";
/** An API key the stand-in key authentication accepts, and one it refuses. */
const GOOD_KEY = "nx_live_fixture_good";
const BAD_KEY = "nx_live_fixture_bad";

/** An operation the site door offers, and one only this machine's door does. */
const SITE_READ = "fixture.read";
const LOCAL_ONLY = "fixture.local";

/** The body of a call naming an ID no operation has. */
const NO_SUCH_OPERATION = { operation: "fixture.nothing", input: {} };

/** A limit store that answers nothing, as one whose database is away. */
const downStore: LimitStore = {
  shared: true,
  update: () => Promise.reject(limitStoreUnavailable("unreachable")),
  read: () => Promise.reject(limitStoreUnavailable("unreachable")),
  sweep: () => Promise.reject(limitStoreUnavailable("unreachable")),
};

/** What the door reads of the running site. */
interface SiteFacts {
  environment: SiteEnvironment;
  held: boolean;
  schemaVersion: string | null;
}

/** The site the door runs on unless a test says otherwise: staging, not held. */
const STAGING_SITE: SiteFacts = {
  environment: "staging",
  held: false,
  schemaVersion: "20261201_120000_add_menus",
};

interface Door {
  call(
    method: string,
    headers?: Record<string, string>,
    path?: string[],
    body?: unknown
  ): Promise<Response>;
  /** The Activity rows the runs handed over. */
  rows: OperationRunRow[];
  /** How many times the door asked for its dependencies. */
  started: () => number;
  /** How many times the door read the site's environment, held state or schema version. */
  siteStateReads: () => number;
  /** What the door logged on the site of a read it left out, by field. */
  siteReadWarnings: string[];
  signIn: string;
  pass: string;
  aiAppPass: string;
}

async function doorAt(
  level: AIAccessLevel,
  options: {
    store?: LimitStore;
    /** Where what agents change is counted, apart from the door's own calls. */
    changesStore?: LimitStore;
    /**
     * Plugins' operations, listed after core's, typed as the list takes them
     * so a fixture carries everything the list requires of a plugin.
     */
    plugins?: OperationListSources["plugins"];
    /** Whether the site's configuration allows phone sign-in; it does unless said. */
    phoneSignIn?: boolean;
    /** The running site's environment, held state and schema version: staging and not held unless said. */
    siteState?: SiteFacts;
    /** A read of the site that fails, as a broken database or start would. */
    failingRead?: keyof SiteFacts;
    /** Whether the fixture's API key is marked as an agent's; it isn't unless said. */
    keyForAgent?: boolean;
    /** Core operations listed after the fixture's own. */
    core?: readonly OperationDefinition[];
    /** The site's run record; one holding a single queued run unless said. */
    runs?: OperationRunRecord;
    /** The site's approval requests, where the test holds runs for approval. */
    approvals?: () => ApprovalRequests;
  } = {}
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
  // A real AI-app pass, begun on consent and exchanged for its tokens, so
  // only the door it is for can refuse it.
  const consent = await credentials.beginAiAppConsent({
    userId: "u1",
    connectionId: "connection-1",
    appName: "An AI app",
    audience: "https://site.example/admin/api/mcp",
    ...AI_APP_CLIENT,
    issuedBy: PLUGIN,
    sessionEpoch: 0,
  });
  if (!consent.ok) throw new Error("consent refused");
  const aiApp = await credentials.issueAiAppPass(
    consent.grantCode,
    AI_APP_EXCHANGE,
    askedBy("https://site.example/admin/api/mcp")
  );
  if (!aiApp.ok) throw new Error("AI-app pass refused");
  const limits = createCommandDoorLimits({
    store: options.store ?? createMemoryLimitStore(),
    secret: SECRET,
    singleInstance: true,
    transactions: { transactionOpenInFlow: () => false },
    // The test names each client's address itself.
    clientAddress: request => request.headers.get("x-test-address"),
    clientOf: rateLimitClient,
  });
  const changes = memoryChangeLimit(options.changesStore);
  const operations = await assembleOperationList({
    core: [
      readOperation({
        id: SITE_READ,
        command: ["fixture", "read"],
        input: z.object({}),
        examples: [{ summary: "Read", input: {} }],
        // A plain read: it makes no plan.
        plan: undefined,
        run: () => Promise.resolve({ items: [] }),
      }),
      readOperation({
        id: LOCAL_ONLY,
        command: ["fixture", "local"],
        input: z.object({}),
        examples: [{ summary: "Read here", input: {} }],
        doors: ["local"],
      }),
      ...(options.core ?? []),
    ],
    plugins: options.plugins,
  });
  const rows: OperationRunRow[] = [];
  const key: CommandDoorApiKey = {
    userId: "u1",
    permissions: [],
    grants: [],
    roles: [],
    keyHoldsSuperAdmin: false,
    apiKeyId: "k1",
    forAgent: options.keyForAgent === true,
  };
  let started = 0;
  let siteStateReads = 0;
  const siteReadWarnings: string[] = [];
  /** The read of `field`: counted, and failing where the test says. */
  const siteRead =
    <K extends keyof SiteFacts>(field: K) =>
    (): Promise<SiteFacts[K]> => {
      siteStateReads += 1;
      if (options.failingRead === field) {
        return Promise.reject(new Error(`${field} could not be read`));
      }
      return Promise.resolve((options.siteState ?? STAGING_SITE)[field]);
    };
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
      apiKeys: request => {
        const header = request.headers.get("authorization");
        if (header === `Bearer ${GOOD_KEY}`) return Promise.resolve(key);
        return Promise.resolve(
          createErrorResponse(
            401,
            "Invalid API key",
            "Authentication required."
          )
        );
      },
      limits,
      changes,
      phoneSignInAllowed: () => options.phoneSignIn !== false,
      operations: () => Promise.resolve(operations),
      runs: () => options.runs ?? runRecord(),
      ...(options.approvals === undefined
        ? {}
        : { approvals: options.approvals }),
      // Who holds every permission: this suite is about the door, and the
      // run path's own check is held on a database elsewhere.
      actorFor: caller =>
        Promise.resolve({
          credential:
            caller.kind === "api-key"
              ? caller.key.forAgent
                ? ("agent-key" as const)
                : ("api-key" as const)
              : caller.credential.purpose === "agent-pass"
                ? ("agent-pass" as const)
                : ("cli-sign-in" as const),
          caller: {
            kind: "person",
            person: { id: "u1", name: "Uma" },
            holds: () => Promise.resolve(true),
            isSuperAdmin: () => Promise.resolve(false),
          },
          site: { forAccess: () => ({}) as OperationSite },
          activity: {
            recordsReads: true,
            record: row => {
              rows.push(row);
              return Promise.resolve();
            },
          },
        }),
      siteState: {
        environment: siteRead("environment"),
        held: siteRead("held"),
        schemaVersion: siteRead("schemaVersion"),
        warn: (_message, context) => {
          siteReadWarnings.push(String(context.field));
        },
      },
    });
  };
  const serve = createCommandDoor(deps);
  return {
    // A POST names an ID no operation has unless the test gives a body.
    call: (
      method,
      headers = {},
      path = ["command"],
      body = NO_SUCH_OPERATION
    ) =>
      serve(
        new Request(`${SITE}/api/${path.join("/")}`, {
          method,
          // The protocol version the command line speaks, unless the test names another.
          headers: {
            "x-test-address": "203.0.113.9",
            "nextly-protocol-version": "1",
            ...headers,
          },
          ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        }),
        path
      ),
    rows,
    started: () => started,
    siteStateReads: () => siteStateReads,
    siteReadWarnings,
    signIn: signIn.accessToken,
    pass: pass.accessToken,
    aiAppPass: aiApp.accessToken,
  };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** A run record holding one queued run, counting what it is asked. */
function runRecord() {
  const run = queuedStubRun();
  return {
    start: vi.fn(() => Promise.resolve(run)),
    get: vi.fn(() => Promise.resolve(run)),
    list: vi.fn(() => Promise.resolve([run])),
    cancel: vi.fn(() => Promise.resolve(run)),
    resume: vi.fn(() => Promise.resolve(run)),
    kindOf: vi.fn(() => Promise.resolve(run.kind)),
    maySteer: vi.fn(() => Promise.resolve(true)),
    mayRead: vi.fn(() => Promise.resolve(false)),
  } satisfies OperationRunRecord;
}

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

  it("refuses an AI-app pass and a token it never issued, 401 with invalid_token", async () => {
    const door = await doorAt("full");
    for (const token of [door.aiAppPass, "not-a-token"]) {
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
    // not answered as missing: the whole subtree is the door's, the
    // discovery document's one verb and path apart.
    expect((await door.call("GET", {}, ["command", "jobs"])).status).toBe(401);
    expect((await door.call("POST", {}, ["command", "discovery"])).status).toBe(
      401
    );
    for (const token of [door.signIn, door.pass]) {
      const run = await door.call("POST", bearer(token));
      expect(run.status).toBe(404);
      expect((await errorOf(run)).message).toBe(
        "No operation by that ID runs through this door."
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
      expect((await door.call("POST", bearer(door.aiAppPass))).status).toBe(
        401
      );
    }
    // A call with no bearer is no authentication attempt, and counts nothing.
    expect((await door.call("POST")).status).toBe(401);
    expect((await door.call("POST", bearer(door.signIn))).status).toBe(404);
    expect((await door.call("POST", bearer(door.aiAppPass))).status).toBe(401);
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

describe("the command door's runs", () => {
  it("runs an operation the site door offers, answered with its outcome", async () => {
    const door = await doorAt("read-only");
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      operation: SITE_READ,
      input: {},
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      message: "Ran `nextly fixture read`.",
      operation: SITE_READ,
      status: "done",
      exitCode: 0,
      result: { items: [] },
    });
    // The door's run path recorded the read.
    expect(door.rows).toHaveLength(1);
    expect(door.rows[0]).toMatchObject({ outcome: "done", level: "read" });
  });

  it("starts a long operation's run on the site's run record, answered 202 with its job", async () => {
    const runs = runRecord();
    const door = await doorAt("full", { core: [stubExportOperation], runs });
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      operation: STUB_EXPORT,
      input: { items: 3 },
    });
    expect(response.status).toBe(202);
    const body = (await response.json()) as {
      status?: string;
      job?: { id?: string; operation?: string; state?: string };
    };
    expect(body.status).toBe("started");
    expect(body.job).toMatchObject({
      id: "run-1",
      operation: STUB_EXPORT,
      state: "queued",
    });
    // Recorded once, for the jobs runner, under the operation's own ID.
    expect(runs.start).toHaveBeenCalledTimes(1);
    expect(runs.start).toHaveBeenCalledWith(
      expect.objectContaining({ kind: STUB_EXPORT, runsIn: "jobs" })
    );
  });

  it("records a long operation's run with the credential each caller came with, by its id, and the permission it needs", async () => {
    const runs = runRecord();
    const door = await doorAt("full", { core: [stubExportOperation], runs });
    const kindOf = async (token: string) => {
      runs.start.mockClear();
      const response = await door.call("POST", bearer(token), undefined, {
        operation: STUB_EXPORT,
        input: { items: 3 },
      });
      expect(response.status).toBe(202);
      const [request] = runs.start.mock.calls[0] as unknown as [StartDataRun];
      expect(request.needs).toEqual([`update-${FIXTURE_POSTS}`]);
      expect(request.startedBy).toEqual(expect.any(String));
      // The id of a credential, and nothing of its token.
      expect(JSON.stringify(request)).not.toContain(token);
      const { startedWith } = request;
      if (startedWith === undefined || !("id" in startedWith)) {
        throw new Error("the run names no credential");
      }
      expect(startedWith.id).not.toBe("");
      return startedWith.kind;
    };
    expect(await kindOf(door.signIn)).toBe("cli-sign-in");
    expect(await kindOf(door.pass)).toBe("agent-pass");
  });

  it("lists and reads background runs through the site door", async () => {
    const runs = runRecord();
    const door = await doorAt("full", {
      core: [stubExportOperation, ...JOBS_OPERATIONS],
      runs,
    });
    const listed = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "jobs.list",
      input: {},
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      status: "done",
      result: { items: [expect.objectContaining({ id: "run-1" })] },
    });
    const read = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "jobs.get",
      input: { id: "run-1" },
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      status: "done",
      result: { id: "run-1", operation: STUB_EXPORT, state: "queued" },
    });
    // Read through the one record the door was handed.
    expect(runs.list).toHaveBeenCalledTimes(1);
    expect(runs.get).toHaveBeenCalledWith("run-1");
  });

  it("tells a failed run's stored failure only as a fixed message through the site door", async () => {
    // A step's thrown message, as a driver words it: table names and a rejected value.
    const stored =
      'duplicate key value violates unique constraint "nextly_posts_pkey": Key (id)=(p-41) already exists';
    const failed = {
      ...queuedStubRun(),
      state: "failed" as const,
      error: stored,
    };
    const runs = { ...runRecord(), get: vi.fn(() => Promise.resolve(failed)) };
    const door = await doorAt("full", {
      core: [stubExportOperation, ...JOBS_OPERATIONS],
      runs,
    });
    const read = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "jobs.get",
      input: { id: "run-1" },
    });
    expect(read.status).toBe(200);
    const text = await read.text();
    expect(JSON.parse(text)).toMatchObject({
      result: {
        state: "failed",
        failure: { message: "The background run failed." },
      },
    });
    expect(text).not.toContain("nextly_posts_pkey");
  });

  it("keeps resuming a run for a person's own sign-in, refusing an agent pass", async () => {
    const runs = runRecord();
    const door = await doorAt("full", {
      core: [stubExportOperation, ...JOBS_OPERATIONS],
      runs,
    });
    const asked = (token: string) =>
      door.call("POST", bearer(token), undefined, {
        operation: "jobs.resume",
        input: { id: "run-1" },
      });

    const byAgent = await asked(door.pass);
    expect((await errorOf(byAgent)).code).toBe("OPERATION_KEPT_FOR_PERSON");
    expect(runs.resume).not.toHaveBeenCalled();

    // The control: the person's own sign-in resumes it.
    const byPerson = await asked(door.signIn);
    expect(byPerson.status).toBe(200);
    // At the step its plan was told the run stands at.
    expect(runs.resume).toHaveBeenCalledWith("run-1", { step: 0 });
    // The run it steered comes back as the outcome's job, as the same command gives it locally.
    expect(await byPerson.json()).toMatchObject({
      status: "done",
      job: { id: "run-1", operation: STUB_EXPORT, state: "queued" },
    });
  });

  it("hands on a list's page, so the next one can be asked for", async () => {
    const door = await doorAt("full", {
      core: [stubExportOperation, ...JOBS_OPERATIONS],
    });
    const listed = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "jobs.list",
      input: {},
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      status: "done",
      page: { next: null, truncated: false },
    });
  });

  it("answers an operation without the site door exactly as an unknown ID", async () => {
    const door = await doorAt("full");
    const local = await door.call("POST", bearer(door.signIn), undefined, {
      operation: LOCAL_ONLY,
      input: {},
    });
    const unknown = await door.call("POST", bearer(door.signIn));
    expect(local.status).toBe(404);
    expect(unknown.status).toBe(404);
    const strip = (error: Record<string, unknown>) => ({
      ...error,
      requestId: undefined,
    });
    expect(strip(await errorOf(local))).toEqual(strip(await errorOf(unknown)));
    // Neither reached an operation, so neither is recorded.
    expect(door.rows).toEqual([]);
  });

  it("refuses a body that names no operation, 400, recording nothing", async () => {
    const door = await doorAt("full");
    for (const body of [{}, { operation: SITE_READ, extra: 1 }, "text"]) {
      const response = await door.call(
        "POST",
        bearer(door.signIn),
        undefined,
        body
      );
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await errorOf(response)).code).toBe("INVALID_INPUT");
    }
    expect(door.rows).toEqual([]);
  });

  it("takes an API key as a caller, and counts a refused key toward the wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const door = await doorAt("full");
    const run = await door.call("POST", bearer(GOOD_KEY), undefined, {
      operation: SITE_READ,
      input: {},
    });
    expect(run.status).toBe(200);
    for (let i = 0; i < 10; i++) {
      const refused = await door.call("POST", bearer(BAD_KEY));
      expect(refused.status).toBe(401);
      expect(refused.headers.get("www-authenticate")).toBe(
        'Bearer error="invalid_token"'
      );
      expect(await refused.text()).not.toContain(BAD_KEY);
    }
    // Ten refused keys in a row: the address now waits, valid key or not.
    expect((await door.call("POST", bearer(GOOD_KEY))).status).toBe(429);
  });
});

/** A change the site door offers, with a plan, answering the id it was given. */
const SITE_PUBLISH = writeOperation({
  id: "fixture.publish",
  command: ["fixture", "publish"],
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string() }),
  examples: [{ summary: "Publish one", input: { id: "1" } }],
  plan: () => Promise.resolve({ steps: ["Publish"], triggers: [], target: {} }),
  run: (_context, input) =>
    Promise.resolve({ id: (input as { id: string }).id }),
});

/** A plan's body of `count` publishes. */
const publishes = (count: number) => ({
  plan: Array.from({ length: count }, (_, index) => ({
    operation: SITE_PUBLISH.id,
    input: { id: String(index) },
  })),
});

describe("the command door's plans", () => {
  it("takes a plan's body beside the single form, and refuses a body mixing the two or an item of another shape, 400", async () => {
    const door = await doorAt("full", { core: [SITE_PUBLISH] });
    const ran = await door.call(
      "POST",
      bearer(door.signIn),
      undefined,
      publishes(2)
    );
    expect(ran.status).toBe(200);
    expect(await ran.json()).toMatchObject({
      status: "done",
      exitCode: 0,
      results: [
        { operation: SITE_PUBLISH.id, status: "done", result: { id: "0" } },
        { operation: SITE_PUBLISH.id, status: "done", result: { id: "1" } },
      ],
    });
    expect(door.rows.map(row => row.outcome)).toEqual(["done", "done"]);

    // Two valid operations, one of them carrying a field an item does not
    // take: refused for that field alone, as the same plan without it runs.
    const withExtra = publishes(2);
    const extra = {
      plan: [withExtra.plan[0], { ...withExtra.plan[1], dryRun: true }],
    };
    for (const body of [
      { ...publishes(2), operation: SITE_PUBLISH.id },
      extra,
    ]) {
      const response = await door.call(
        "POST",
        bearer(door.signIn),
        undefined,
        body
      );
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await errorOf(response)).code).toBe("INVALID_INPUT");
    }
    const without = await door.call(
      "POST",
      bearer(door.signIn),
      undefined,
      withExtra
    );
    expect(without.status).toBe(200);
  });

  it("refuses a plan of one or of twenty-one operations naming the cap, before any operation is looked up", async () => {
    const door = await doorAt("full", { core: [SITE_PUBLISH] });
    for (const count of [1, 21]) {
      const body = publishes(count);
      // An unknown ID among them: the cap answers first, never its not-found.
      body.plan[0] = { operation: "fixture.nothing", input: { id: "0" } };
      const response = await door.call(
        "POST",
        bearer(door.signIn),
        undefined,
        body
      );
      expect(response.status, String(count)).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe("INVALID_INPUT");
      expect(error.message).toMatch(/20 operations/);
    }
    expect(door.rows).toEqual([]);
  });

  it("answers a plan holding an operation without the site door exactly as an unknown ID, naming no place in the plan", async () => {
    const door = await doorAt("full", { core: [SITE_PUBLISH] });
    const plan = await door.call("POST", bearer(door.signIn), undefined, {
      plan: [
        { operation: SITE_PUBLISH.id, input: { id: "1" } },
        { operation: LOCAL_ONLY, input: {} },
      ],
    });
    const unknown = await door.call("POST", bearer(door.signIn));
    expect(plan.status).toBe(404);
    const strip = (error: Record<string, unknown>) => ({
      ...error,
      requestId: undefined,
    });
    expect(strip(await errorOf(plan))).toEqual(strip(await errorOf(unknown)));
    expect(door.rows).toEqual([]);
  });

  it("refuses a read in a plan as invalid input, its place only in the error's data", async () => {
    const door = await doorAt("full", { core: [SITE_PUBLISH] });
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      plan: [
        { operation: SITE_PUBLISH.id, input: { id: "1" } },
        { operation: SITE_READ, input: {} },
      ],
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { code: string; message: string; data?: unknown };
    };
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.data).toEqual({ planItems: [1] });
    expect(body.error.message).toContain("`nextly fixture read`");
    expect(body.error.message).not.toMatch(/\d/);
    expect(door.rows).toEqual([]);
  });

  it("answers each operation of a plan with what it declares that a person's question reads: content, and its permission", async () => {
    // A delete of content: the one a person's own run types the site's name for, which the
    // command line can tell only from what the site states, holding no declaration of it.
    const contentDelete = writeOperation({
      id: "fixture.delete",
      command: ["fixture", "delete"],
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string() }),
      examples: [{ summary: "Delete one", input: { id: "1" } }],
      effects: {
        destroys: true,
        idempotent: true,
        outside: false,
        spendsAi: false,
      },
      content: "write",
      permission: { kind: "permission", name: "delete-posts" },
      plan: () =>
        Promise.resolve({
          steps: ["Delete"],
          triggers: [],
          target: {},
          removesForGood: false,
        }),
      run: (_context, input) =>
        Promise.resolve({ id: (input as { id: string }).id }),
    });
    const door = await doorAt("full", { core: [SITE_PUBLISH, contentDelete] });
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      plan: [
        { operation: SITE_PUBLISH.id, input: { id: "1" } },
        { operation: contentDelete.id, input: { id: "2" } },
      ],
      dryRun: true,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: {
        operation: string;
        declared?: unknown;
        plan: { effects?: { destroys?: boolean } };
      }[];
    };
    expect(body.items.map(each => [each.operation, each.declared])).toEqual([
      [
        SITE_PUBLISH.id,
        { permission: { kind: "permission", name: "publish-posts" } },
      ],
      [
        contentDelete.id,
        {
          content: "write",
          permission: { kind: "permission", name: "delete-posts" },
        },
      ],
    ]);
    expect(body.items.map(each => each.plan.effects?.destroys)).toEqual([
      false,
      true,
    ]);
    expect(door.rows).toEqual([]);
  });

  it("refuses an API key's whole plan holding an operation that runs only once approved on the page, which a key's run never waits for", async () => {
    // Page-only: critical, the site's door alone, run only from the page's decision.
    const pageOnly = writeOperation({
      id: "fixture.page-only",
      command: ["fixture", "page-only"],
      level: "critical",
      doors: ["site"],
      pageOnly: true,
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string() }),
      examples: [{ summary: "Ask once", input: { id: "1" } }],
      plan: () => Promise.resolve({ steps: ["Ask"], triggers: [], target: {} }),
      run: (_context, input) =>
        Promise.resolve({ id: (input as { id: string }).id }),
    });
    const door = await doorAt("full", { core: [SITE_PUBLISH, pageOnly] });
    const response = await door.call("POST", bearer(GOOD_KEY), undefined, {
      plan: [
        { operation: SITE_PUBLISH.id, input: { id: "1" } },
        { operation: pageOnly.id, input: { id: "2" } },
      ],
    });
    expect(response.status).toBe(403);
    const body = (await response.json()) as {
      error: { code: string; data?: unknown };
    };
    expect(body.error.code).toBe("APPROVALS_NOT_AVAILABLE");
    expect(body.error.data).toEqual({ planItems: [1] });
    // The publish planned before it never ran: the refused operation's own row alone.
    expect(door.rows.map(row => row.outcome)).toEqual(["refused"]);
  });

  it("refuses an agent's whole plan holding an act kept for a person, and runs the same plan for the person's own sign-in", async () => {
    const personOnly = writeOperation({
      id: "fixture.approve",
      command: ["fixture", "approve"],
      personOnly: true,
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string() }),
      examples: [{ summary: "Approve one", input: { id: "1" } }],
      plan: () =>
        Promise.resolve({ steps: ["Approve"], triggers: [], target: {} }),
      run: (_context, input) =>
        Promise.resolve({ id: (input as { id: string }).id }),
    });
    const door = await doorAt("full", { core: [SITE_PUBLISH, personOnly] });
    const plan = {
      plan: [
        { operation: SITE_PUBLISH.id, input: { id: "1" } },
        { operation: personOnly.id, input: { id: "2" } },
      ],
    };
    const agent = await door.call("POST", bearer(door.pass), undefined, plan);
    expect(agent.status).toBe(403);
    const body = (await agent.json()) as {
      error: { code: string; data?: unknown };
    };
    expect(body.error.code).toBe("OPERATION_KEPT_FOR_PERSON");
    expect(body.error.data).toEqual({ planItems: [1] });
    expect(door.rows.map(row => row.outcome)).toEqual(["refused"]);

    const person = await door.call(
      "POST",
      bearer(door.signIn),
      undefined,
      plan
    );
    expect(person.status).toBe(200);
    expect(await person.json()).toMatchObject({ status: "done" });
    expect(door.rows.map(row => row.outcome)).toEqual([
      "refused",
      "done",
      "done",
    ]);
  });
});

/** An obviously fake key: never a real provider's. */
const FAKE_KEY = "FAKE-door-key-0000000000000000";

/** An operation that takes a secret input, at `level`, answering only that it ran. */
function secretSave(level: "change" | "critical") {
  return writeOperation({
    id: "fixture.keys-save",
    command: ["fixture", "keys-save"],
    input: z.object({ provider: z.string(), key: z.string().min(8) }),
    output: z.object({ saved: z.boolean() }),
    examples: [
      {
        summary: "Save a key",
        input: { provider: "openai", key: "YOUR-KEY-HERE" },
      },
    ],
    level,
    secretInputs: [{ field: "key", env: "FIXTURE_KEY" }],
    run: () => Promise.resolve({ saved: true }),
  });
}

describe("the command door and a secret input", () => {
  it("runs it and answers without echoing it, keeping it out of the Activity row", async () => {
    const door = await doorAt("full", { core: [secretSave("change")] });
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "fixture.keys-save",
      input: { provider: "openai", key: FAKE_KEY },
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ result: { saved: true } });
    expect(text).not.toContain(FAKE_KEY);
    expect(JSON.stringify(door.rows)).not.toContain(FAKE_KEY);
  });

  it("refuses bad input naming the field, never what was sent", async () => {
    const door = await doorAt("full", { core: [secretSave("change")] });
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "fixture.keys-save",
      input: { provider: "openai", key: "FAKE" },
    });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('"FAKE"');
  });

  it("never holds such a run for approval, so no request keeps the secret", async () => {
    const hold = vi.fn(() => Promise.reject(new Error("must not be held")));
    // Only `hold` is reached by a run; the rest of the requests' service is never asked here.
    const approvals = { hold } as unknown as ApprovalRequests;
    const door = await doorAt("full", {
      core: [secretSave("critical")],
      siteState: { ...STAGING_SITE, environment: "production" },
      approvals: () => approvals,
    });
    const response = await door.call("POST", bearer(door.signIn), undefined, {
      operation: "fixture.keys-save",
      input: { provider: "openai", key: FAKE_KEY },
    });
    expect(response.status).toBe(403);
    expect(hold).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain(FAKE_KEY);
  });
});

describe("the command door's discovery document", () => {
  /** The document a GET answers with, the site's version read as written. */
  async function documentOf(response: Response) {
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()) as Record<string, unknown> & {
      nextly: { version: string };
      operations: { id: string }[];
      signIn: { methods: string[] };
    };
  }

  it("describes the site to a caller with no token, offering only the site door's operations", async () => {
    const door = await doorAt("read-only");
    const document = await documentOf(
      await door.call("GET", {}, ["command", "discovery"])
    );
    expect(document.nextly.version).toMatch(/^\d+\.\d+\.\d+/);
    expect({ ...document, nextly: { version: "<version>" } })
      .toMatchInlineSnapshot(`
      {
        "limits": {
          "files": "none",
          "planOperations": 20,
          "requestBytes": 1048576,
        },
        "nextly": {
          "version": "<version>",
        },
        "operations": [
          {
            "command": [
              "fixture",
              "read",
            ],
            "id": "fixture.read",
            "level": "read",
            "long": false,
            "version": 1,
          },
        ],
        "protocol": {
          "current": 1,
          "served": [
            1,
          ],
        },
        "signIn": {
          "issuer": "https://site.example",
          "methods": [
            "browser",
            "phone",
          ],
        },
      }
    `);
    // The site's environment and held state go only to a signed-in caller.
    expect(door.siteStateReads()).toBe(0);
  });

  it("lists a plugin's operation once the plugin is installed", async () => {
    const plugin = "@acme/nextly-plugin-stock";
    const without = await documentOf(
      await (await doorAt("full")).call("GET", {}, ["command", "discovery"])
    );
    expect(without.operations.map(op => op.id)).toEqual([SITE_READ]);
    const door = await doorAt("full", {
      plugins: [
        {
          name: plugin,
          // The plugin declares the one permission its operation names, as a
          // plugin must: the list refuses an operation naming one it doesn't own.
          owns: { collections: [], permissions: ["read-stock"] },
          operations: [
            readOperation({
              id: "stock.count",
              command: ["stock", "count"],
              input: z.object({}),
              examples: [{ summary: "Count", input: {} }],
              permission: { kind: "permission", name: "read-stock" },
              level: "read",
              long: true,
              // A long operation records a run, so it writes: it offers a dry run, and keeps
              // the fixture's plan.
              dryRun: true,
              source: { kind: "plugin", name: plugin },
            }),
          ],
        },
      ],
    });
    const document = await documentOf(
      await door.call("GET", {}, ["command", "discovery"])
    );
    expect(document.operations).toEqual([
      expect.objectContaining({ id: SITE_READ }),
      {
        id: "stock.count",
        version: 1,
        command: ["stock", "count"],
        level: "read",
        long: true,
      },
    ]);
  });

  it("names browser sign-in alone where the site turns phone sign-in off", async () => {
    const door = await doorAt("drafts", { phoneSignIn: false });
    const document = await documentOf(
      await door.call("GET", {}, ["command", "discovery"])
    );
    expect(document.signIn.methods).toEqual(["browser"]);
  });

  it("answers whatever protocol version the call names, or none", async () => {
    const door = await doorAt("read-only");
    for (const version of ["1", "0", "2", "not-a-version"]) {
      const response = await door.call(
        "GET",
        { "nextly-protocol-version": version },
        ["command", "discovery"]
      );
      expect(response.status, version).toBe(200);
    }
  });

  it("is held to the client's own limit, before anything is listed", async () => {
    const door = await doorAt("full");
    // An address's 300 calls a minute, then the 301st refused.
    for (let call = 0; call < 300; call++) {
      const response = await door.call("GET", {}, ["command", "discovery"]);
      expect(response.status).toBe(200);
    }
    const refused = await door.call("GET", {}, ["command", "discovery"]);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("the command door's protocol version", () => {
  it("lets a call naming the version it serves on to authentication", async () => {
    const door = await doorAt("full");
    expect((await door.call("POST")).status).toBe(401);
  });

  it("refuses a call naming none, an older or a newer version, 400, before authentication", async () => {
    const door = await doorAt("full");
    const cases = [
      { given: undefined, asked: null, upgrade: "Upgrade the command line" },
      { given: "0", asked: 0, upgrade: "Upgrade the command line" },
      { given: "2", asked: 2, upgrade: "Upgrade Nextly on the site" },
    ];
    for (const { given, asked, upgrade } of cases) {
      const headers: Record<string, string> = {
        ...bearer(door.signIn),
        "nextly-protocol-version": given ?? "",
      };
      const response = await door.call("POST", headers);
      expect(response.status, String(given)).toBe(400);
      const body = (await response.json()) as {
        error: { code: string; message: string; data: unknown };
      };
      expect(body.error.code).toBe("PROTOCOL_VERSION_UNSUPPORTED");
      expect(body.error.message).toContain("serves command protocol 1");
      expect(body.error.message).toContain(upgrade);
      expect(body.error.data).toEqual({ served: [1], asked });
    }
    // Refused before the operation was reached: nothing ran, nothing recorded.
    expect(door.rows).toEqual([]);
  });

  it("refuses a body declared larger than the limit the document states, 413", async () => {
    const door = await doorAt("full");
    const response = await door.call("POST", {
      ...bearer(door.signIn),
      "content-length": String(1_048_577),
    });
    expect(response.status).toBe(413);
    expect((await errorOf(response)).message).toContain("1048576 bytes");
    expect(door.rows).toEqual([]);
  });
});

describe("the command door's caller", () => {
  it("names who a token acts for: the person, the credential and the agent of a pass", async () => {
    const door = await doorAt("read-only");
    const signedIn = await door.call("GET", bearer(door.signIn), [
      "command",
      "caller",
    ]);
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get("cache-control")).toBe("no-store");
    expect(await signedIn.json()).toEqual({
      person: { id: "u1", name: "Uma" },
      credential: "cli-sign-in",
      agent: null,
      environment: "staging",
      held: false,
      schemaVersion: "20261201_120000_add_menus",
    });
    const pass = await door.call("GET", bearer(door.pass), [
      "command",
      "caller",
    ]);
    expect(await pass.json()).toEqual({
      person: { id: "u1", name: "Uma" },
      credential: "agent-pass",
      agent: "an agent",
      environment: "staging",
      held: false,
      schemaVersion: "20261201_120000_add_menus",
    });
    // Nothing ran, so nothing was recorded.
    expect(door.rows).toEqual([]);
  });

  it("tells a signed-in caller the site's environment, that it is held, and its schema version", async () => {
    const door = await doorAt("read-only", {
      siteState: {
        environment: "production",
        held: true,
        schemaVersion: null,
      },
    });
    const answer = await door.call("GET", bearer(door.signIn), [
      "command",
      "caller",
    ]);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({
      environment: "production",
      held: true,
      schemaVersion: null,
    });
  });

  it("still answers who a caller is where a read of the site fails, leaving that one out and logging it", async () => {
    const door = await doorAt("read-only", { failingRead: "held" });
    const answer = await door.call("GET", bearer(door.signIn), [
      "command",
      "caller",
    ]);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      person: { id: "u1", name: "Uma" },
      credential: "cli-sign-in",
      agent: null,
      environment: "staging",
      schemaVersion: "20261201_120000_add_menus",
    });
    expect(door.siteReadWarnings).toEqual(["held"]);
  });

  it("answers no one who presents no token, and is not there while AI access is Off", async () => {
    const open = await doorAt("full");
    expect((await open.call("GET", {}, ["command", "caller"])).status).toBe(
      401
    );
    // Nothing about the site is read for a caller the door has not authenticated.
    expect(open.siteStateReads()).toBe(0);
    const shut = await doorAt("off");
    expect(
      (await shut.call("GET", bearer(shut.signIn), ["command", "caller"]))
        .status
    ).toBe(404);
    expect(shut.siteStateReads()).toBe(0);
  });
});

describe("what an agent may change on a live site", () => {
  const LIVE: SiteFacts = { ...STAGING_SITE, environment: "production" };
  const ran = vi.fn(() => Promise.resolve({ id: "1" }));
  /** A change to as many items as its input says, as its plan names them. */
  const sweep = writeOperation({
    id: "fixture.sweep",
    command: ["fixture", "sweep"],
    input: z.object({ items: z.number() }),
    examples: [{ summary: "Sweep", input: { items: 2 } }],
    plan: (_context: unknown, input: unknown) =>
      Promise.resolve({
        steps: ["Sweep"],
        triggers: [],
        target: {},
        removesForGood: false,
        summary: {
          action: "Sweep",
          count: (input as { items: number }).items,
          unit: { one: "post", other: "posts" },
        },
      }),
    run: ran,
  });
  const body = (items: number, dryRun = false) => ({
    operation: sweep.id,
    input: { items },
    ...(dryRun ? { dryRun } : {}),
  });
  const plan = (...items: number[]) => ({
    plan: items.map(each => ({ operation: sweep.id, input: { items: each } })),
  });
  const at = (siteState: SiteFacts = LIVE, changesStore?: LimitStore) =>
    doorAt("full", {
      core: [sweep],
      siteState,
      ...(changesStore ? { changesStore } : {}),
    });
  const ask = (door: Door, asked: unknown, token = door.pass) =>
    door.call("POST", bearer(token), ["command"], asked);
  /** Take `count` changes, which must all go ahead. */
  async function spend(door: Door, count: number) {
    for (let left = count; left > 0; left -= 25) {
      expect((await ask(door, body(Math.min(25, left)))).status).toBe(200);
    }
  }

  beforeEach(() => ran.mockClear());

  it("refuses the change past 100 items with 429, how many are left and when it fits, and runs nothing", async () => {
    const door = await at();
    await spend(door, 96);
    ran.mockClear();
    const refused = await ask(door, body(12));
    expect(refused.status).toBe(429);
    const wait = Number(refused.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(9 * 60);
    expect(wait).toBeLessThanOrEqual(10 * 60 + 19);
    const error = await errorOf(refused);
    expect(error.code).toBe("AGENT_CHANGE_LIMIT_REACHED");
    expect(error.message).toBe(
      `Limit reached: an agent may change at most 100 items in 10 minutes on a live site. This run counts as 12, and 4 are left. Nothing was changed. Try again in ${Math.ceil(wait / 60)} minutes (${wait} seconds), or change fewer items.`
    );
    expect(ran).not.toHaveBeenCalled();
    // The refusal took nothing: the four that were left are.
    expect((await ask(door, body(4))).status).toBe(200);
  });

  it("counts neither a dry run nor a refused run nor a read", async () => {
    const door = await at();
    await spend(door, 99);
    expect((await ask(door, body(25, true))).status).toBe(200);
    // More than 25 items is refused by the approval rules, before the count.
    expect((await ask(door, body(26))).status).toBe(409);
    expect((await ask(door, { operation: SITE_READ, input: {} })).status).toBe(
      200
    );
    expect((await ask(door, body(1))).status).toBe(200);
    expect((await ask(door, body(1))).status).toBe(429);
  });

  it("asks nothing of the count for a dry run, a read, a refused plan, or a person's run, and asks before a change begins", async () => {
    const memory = createMemoryLimitStore();
    /** The rule each update asked about: the part of its key after the limit's name. */
    const asked: string[] = [];
    const door = await at(LIVE, {
      shared: true,
      read: keys => memory.read(keys),
      sweep: () => memory.sweep(),
      update: (keys, apply) => {
        asked.push(...keys.map(key => key.split("\u001f")[1] ?? key));
        // Never once the change began.
        expect(ran).not.toHaveBeenCalled();
        return memory.update(keys, apply);
      },
    });
    expect((await ask(door, body(5, true))).status).toBe(200);
    expect((await ask(door, { ...plan(5, 5), dryRun: true })).status).toBe(200);
    expect((await ask(door, { operation: SITE_READ, input: {} })).status).toBe(
      200
    );
    // Refused by the approval rules: one operation, and a plan holding it.
    expect((await ask(door, body(26))).status).toBe(409);
    expect((await ask(door, plan(1, 26))).status).toBe(409);
    expect((await ask(door, body(5), door.signIn)).status).toBe(200);
    expect(asked).toEqual([]);

    // A plan that never fits asks only whether its refusal is on record yet.
    ran.mockClear();
    expect((await ask(door, plan(25, 25, 25, 25, 1))).status).toBe(429);
    expect(asked).toEqual(["refusal-recorded"]);

    // And a change that goes ahead asks once, before it begins (the control).
    asked.length = 0;
    expect((await ask(door, plan(5, 5))).status).toBe(200);
    expect(asked).toEqual(["changes"]);
    expect(ran).toHaveBeenCalledTimes(2);
  });

  it("counts a plan as the sum of its items, before its first operation runs", async () => {
    const door = await at();
    await spend(door, 90);
    ran.mockClear();
    const refused = await ask(door, plan(5, 6));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).not.toBeNull();
    expect((await errorOf(refused)).message).toContain(
      "This run counts as 11, and 10 are left."
    );
    expect(ran).not.toHaveBeenCalled();
    expect((await ask(door, plan(5, 5))).status).toBe(200);
    expect(ran).toHaveBeenCalledTimes(2);
    expect((await ask(door, body(1))).status).toBe(429);
  });

  it("never runs a plan of more than 100 at once, though each operation may run and nothing is spent, and names no wait", async () => {
    const door = await at();
    const refused = await ask(door, plan(25, 25, 25, 25, 1));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeNull();
    expect(await errorOf(refused)).toMatchObject({
      code: "AGENT_CHANGE_LIMIT_REACHED",
      message:
        "Limit reached: an agent may change at most 100 items in 10 minutes on a live site. This plan counts as 101, so it never fits at once. Nothing was changed. Split it into smaller plans.",
    });
    expect(ran).not.toHaveBeenCalled();
    expect(door.rows.at(-1)).toMatchObject({
      outcome: "refused",
      reason: "AGENT_CHANGE_LIMIT_REACHED",
    });
    // A dry run says so, before the agent asks for it.
    const planned = await ask(door, {
      ...plan(25, 25, 25, 25, 1),
      dryRun: true,
    });
    expect(planned.status).toBe(200);
    expect(await planned.json()).toMatchObject({
      wouldBe: "refused",
      error: { code: "AGENT_CHANGE_LIMIT_REACHED" },
    });

    // A person's own sign-in, and an agent's 100, run (controls).
    const asked = await ask(door, plan(25, 25, 25, 25, 1), door.signIn);
    expect(asked.status).toBe(200);
    expect((await ask(door, plan(25, 25, 25, 25))).status).toBe(200);
  });

  it("takes the whole budget for a plugin's change that doesn't say how many it changes", async () => {
    const plugin = "@acme/nextly-plugin-stock";
    const silent = writeOperation({
      id: "stock.sync",
      command: ["stock", "sync"],
      permission: { kind: "permission", name: "update-stock" },
      source: { kind: "plugin", name: plugin },
      input: z.object({ items: z.number().optional() }),
      examples: [{ summary: "Sync", input: {} }],
      plan: (_context: unknown, input: unknown) => {
        const { items } = input as { items?: number };
        return Promise.resolve({
          steps: ["Sync"],
          triggers: [],
          target: {},
          removesForGood: false,
          ...(items === undefined
            ? {}
            : {
                summary: {
                  action: "Sync",
                  count: items,
                  unit: { one: "post", other: "posts" },
                },
              }),
        });
      },
      run: ran,
    });
    const withPlugin = () =>
      doorAt("full", {
        core: [sweep],
        siteState: LIVE,
        plugins: [
          {
            name: plugin,
            owns: { collections: [], permissions: ["update-stock"] },
            operations: [silent],
          },
        ],
      });
    for (const input of [{}, { items: 0 }]) {
      const door = await withPlugin();
      const sync = { operation: silent.id, input };
      expect((await ask(door, sync)).status, JSON.stringify(input)).toBe(200);
      expect((await ask(door, body(1))).status).toBe(429);

      const spent = await withPlugin();
      expect((await ask(spent, body(1))).status).toBe(200);
      const refused = await ask(spent, sync);
      expect(refused.status).toBe(429);
      expect((await errorOf(refused)).message).toContain(
        "This run counts as 100, and 99 are left."
      );
    }
    // One that says how many counts as many (the control).
    const door = await withPlugin();
    expect(
      (await ask(door, { operation: silent.id, input: { items: 3 } })).status
    ).toBe(200);
    expect((await ask(door, plan(25, 25, 25, 22))).status).toBe(200);
    expect((await ask(door, body(1))).status).toBe(429);
  });

  it("writes one Activity row for a limit an agent keeps running into, by one operation or a plan", async () => {
    const door = await at();
    await spend(door, 100);
    const before = door.rows.length;
    for (let i = 0; i < 3; i += 1) await ask(door, body(1));
    await ask(door, plan(1, 1));
    expect(door.rows.slice(before)).toMatchObject([
      { outcome: "refused", reason: "AGENT_CHANGE_LIMIT_REACHED" },
    ]);

    const other = await at();
    await spend(other, 100);
    await ask(other, plan(1, 1));
    expect(other.rows.at(-1)).toMatchObject({
      operation: { id: sweep.id },
      outcome: "refused",
      reason: "AGENT_CHANGE_LIMIT_REACHED",
    });
  });

  it("holds no person's own sign-in to it, nor an agent on a staging site", async () => {
    const live = await at();
    const staging = await at(STAGING_SITE);
    for (let i = 0; i < 6; i += 1) {
      expect((await ask(live, body(25), live.signIn)).status).toBe(200);
      expect((await ask(staging, body(25))).status).toBe(200);
    }
  });

  it("holds a key marked as an agent's to it, apart from the pass beside it, and no other key", async () => {
    const door = await doorAt("full", {
      core: [sweep],
      siteState: LIVE,
      keyForAgent: true,
    });
    for (let i = 0; i < 4; i += 1) {
      expect((await ask(door, body(25), GOOD_KEY)).status).toBe(200);
    }
    const refused = await ask(door, body(1), GOOD_KEY);
    expect(refused.status).toBe(429);
    expect((await errorOf(refused)).code).toBe("AGENT_CHANGE_LIMIT_REACHED");
    // The same person's pass has a budget of its own.
    expect((await ask(door, body(1))).status).toBe(200);

    const ordinary = await at();
    for (let i = 0; i < 5; i += 1) {
      expect((await ask(ordinary, body(25), GOOD_KEY)).status).toBe(200);
    }
  });

  it("holds an agent to it where the site's environment can't be read", async () => {
    const door = await doorAt("full", {
      core: [sweep],
      failingRead: "environment",
    });
    await spend(door, 100);
    expect((await ask(door, body(1))).status).toBe(429);
  });

  it("refuses an agent's change with 503 while it can't be counted, and serves a person's and a dry run", async () => {
    // The door's own calls are counted; only what agents change can't be.
    const away = () => Promise.reject(limitStoreUnavailable("unreachable"));
    const door = await at(LIVE, {
      shared: true,
      read: away,
      sweep: away,
      update: away,
    });
    const refused = await ask(door, body(1));
    expect(refused.status).toBe(503);
    expect(await errorOf(refused)).toMatchObject({
      code: "AGENT_CHANGES_NOT_COUNTED",
      message:
        "This site can't count agents' changes right now, so nothing was changed. Try again shortly.",
    });
    expect(ran).not.toHaveBeenCalled();
    expect(door.rows.at(-1)).toMatchObject({
      outcome: "refused",
      reason: "AGENT_CHANGES_NOT_COUNTED",
    });
    expect((await ask(door, body(1, true))).status).toBe(200);
    expect((await ask(door, body(1), door.signIn)).status).toBe(200);
  });
});
