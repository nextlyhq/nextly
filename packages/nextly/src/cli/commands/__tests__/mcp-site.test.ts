/**
 * `nextly mcp --site <name>`, run through the real program against a site on this machine
 * (`fixture-site`), the system keychain unreachable so the sign-in is kept in a file of the test's
 * own settings folder, and the package's stdio server stood in for by a module that records what
 * core hands it and makes a coding tool's calls through the source.
 *
 * - AI access Off on the site: the command says so, naming the site, starts no server and sends
 *   nothing else; standard output stays empty;
 * - AI access on: the server is handed the site door, who the tools act as by name (the agent and
 *   the person), and the site's address; the line naming the site and the agent is on standard
 *   error; each call is one run on the site's command door carrying the agent pass, never the
 *   person's own sign-in, even when a person started the command at a terminal; the token itself
 *   is never handed to the server;
 * - the site's live rules answer each call: a run its AI access level refuses comes back as that
 *   refusal, and a run held for the approval page as a refusal naming the page.
 *
 * What separates a correct door from a plausible broken one: a server started while AI access is
 * Off; a call sent with the person's own token; the token handed to the package; and a held run
 * answered as done.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readOperation } from "../../../operations/__tests__/fixtures";
import { runProgram } from "../../../operations/core/__tests__/run-program";
import { withoutAgentMarkers } from "../../__tests__/helpers/agent-markers";
import {
  fixtureDocument,
  startFixtureSite,
  type FixtureSite,
} from "../../__tests__/helpers/fixture-site";
import { openSignInStore } from "../../keychain";
import { settingsFolder } from "../../local-settings";
import type { McpStartOptions } from "../mcp-door";

const state = vi.hoisted(() => ({
  home: "",
  core: [] as unknown[],
  started: undefined as unknown,
  results: [] as ({ ok: unknown } | { error: unknown })[],
}));

vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    getPassword(): Promise<string | null> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
    setPassword(): Promise<void> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
    deletePassword(): Promise<boolean> {
      return Promise.reject(new Error("no keychain on this machine"));
    }
  },
}));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: {},
    appConfig: {},
    pluginConsent: undefined,
    projectRoot: state.home,
    configPath: null,
    dependencies: [],
  }),
}));

vi.mock("../../../operations/core", () => ({
  get CORE_OPERATIONS() {
    return state.core;
  },
}));

// The package, found at core's version, and its server stood in for: it records what it is handed
// and calls the one operation the site offers.
vi.mock("../mcp-package", async importOriginal => ({
  ...(await importOriginal<typeof import("../mcp-package")>()),
  findMcpPackage: () => ({ kind: "found", stdioEntry: "/stand-in/stdio.js" }),
  loadStdioModule: async () => ({
    startStdioServer: async (options: McpStartOptions<unknown>) => {
      state.started = options;
      const operation = options.source.operations.find(
        op => op.id === "posts.list"
      );
      if (operation !== undefined) {
        try {
          state.results.push({
            ok: await options.source.run(operation, {}, options.caller),
          });
        } catch (error) {
          state.results.push({ error });
        }
      }
      return { tools: [], closed: Promise.resolve(), close: async () => {} };
    },
  }),
}));

const TOKEN = "eyJfixture.access-token-d41d8cd98f00.signature";
const PASS = "ncc_pass.agent-pass-token-5f1c";

let project: string;
let startedIn: string;
let site: FixtureSite;
let stdinWasTerminal: boolean | undefined;

function documentOffering(offered: boolean) {
  return {
    ...fixtureDocument(site.url),
    operations: offered
      ? [
          {
            id: "posts.list",
            version: 1,
            command: ["posts", "list"],
            level: "read",
            long: false,
          },
        ]
      : [],
  };
}

async function signIn(): Promise<void> {
  const { store } = await openSignInStore({
    settingsFolder: settingsFolder(),
    projectFolder: project,
  });
  await store.replace({
    site: site.url,
    issuer: site.url,
    credentialId: "ncc_fixture",
    accessToken: TOKEN,
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    refreshToken: "refresh-fixture-token-7e4b",
    signInEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
}

/** The site makes agent passes from the kept sign-in, and names who each one acts as. */
function issuesPasses(): void {
  site.routes.set("POST /cli-sign-in/agent-pass", request => {
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const asked = (request.body ?? {}) as { agentName?: string };
    return {
      status: 201,
      body: {
        message: "Agent pass issued.",
        item: {
          kind: "agent-pass",
          credentialId: "ncc_pass_1",
          accessToken: PASS,
          expiresAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
          agentName: asked.agentName ?? "an agent",
          machine: "laptop",
        },
      },
    };
  });
  site.routes.set("GET /command/caller", request => ({
    status: 200,
    body:
      request.headers.authorization === `Bearer ${PASS}`
        ? {
            person: { id: "u1", name: "Ada" },
            credential: "agent-pass",
            agent: "Claude Code",
          }
        : {
            person: { id: "u1", name: "Ada" },
            credential: "cli-sign-in",
            agent: null,
          },
  }));
}

/** The bearer each call to the command door carried, the discovery document's aside. */
const doorBearers = () =>
  site.requests
    .filter(
      request =>
        request.path.includes("/command") &&
        !request.path.includes("/discovery")
    )
    .map(request => request.headers.authorization);

const mcpOnSite = () => runProgram(["mcp", "--site", "live"]);

beforeEach(async () => {
  withoutAgentMarkers();
  stdinWasTerminal = process.stdin.isTTY;
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-mcp-site-")));
  const home = realpathSync(
    mkdtempSync(join(tmpdir(), "nextly-mcp-site-home-"))
  );
  state.home = project;
  state.core = [readOperation()];
  state.started = undefined;
  state.results = [];
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    NEXTLY_SITE: undefined,
    NEXTLY_AI: undefined,
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
  })) {
    vi.stubEnv(name, value);
  }
  site = await startFixtureSite();
  writeFileSync(
    join(project, "nextly.sites.json"),
    JSON.stringify({ sites: { live: { url: site.url, issuer: site.url } } })
  );
  startedIn = process.cwd();
  process.chdir(project);
});

afterEach(async () => {
  Object.defineProperty(process.stdin, "isTTY", {
    value: stdinWasTerminal,
    configurable: true,
  });
  process.chdir(startedIn);
  await site.close();
  vi.unstubAllEnvs();
  rmSync(project, { recursive: true, force: true });
});

describe("`nextly mcp --site`", () => {
  it("says AI access is Off on the site, and starts no server", async () => {
    site.answer = { kind: "status", status: 404 };
    await signIn();
    issuesPasses();
    const run = await mcpOnSite();
    expect(run.code, run.stderr).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(
      `AI access is off on ${new URL(site.url).host}`
    );
    expect(state.started).toBeUndefined();
    expect(doorBearers()).toEqual([]);
  });

  it("serves through the site's door on an agent pass, even started at a terminal", async () => {
    // A person at a terminal, with no agent detected: the server is still an agent's.
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    site.answer = { kind: "document", document: documentOffering(true) };
    await signIn();
    issuesPasses();
    site.routes.set("POST /command", () => ({
      status: 200,
      body: {
        message: "Ran `nextly posts list`.",
        operation: "posts.list",
        status: "done",
        exitCode: 0,
        result: { items: [{ id: "p1" }] },
      },
    }));

    const run = await mcpOnSite();
    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).toBe("");
    const options = state.started as McpStartOptions<unknown>;
    expect(options.door).toBe("site");
    expect(options.setupOnly).toBe(false);
    expect(options.caller).toEqual({ person: "Ada", agent: "Claude Code" });
    expect(options.adminOrigin).toBe(site.url);
    expect(JSON.stringify(options.caller)).not.toContain(PASS);
    expect(options.source.operations.map(op => op.id)).toEqual(["posts.list"]);
    expect(state.results).toEqual([
      { ok: { result: { items: [{ id: "p1" }] } } },
    ]);
    expect(run.stderr).toContain("Claude Code, for Ada");
    // Every call to the door carried the pass, never the person's own sign-in.
    expect(doorBearers().length).toBeGreaterThan(1);
    expect(new Set(doorBearers())).toEqual(new Set([`Bearer ${PASS}`]));
  });

  it("answers each call under the site's live rules: a refusal, and a run held for its approval page", async () => {
    site.answer = { kind: "document", document: documentOffering(true) };
    await signIn();
    issuesPasses();
    site.routes.set("POST /command", () => ({
      status: 403,
      body: {
        error: {
          code: "AI_ACCESS_LEVEL_EXCEEDED",
          message: "This site's AI access level lets agents make drafts only.",
        },
      },
    }));
    await mcpOnSite();
    const refused = state.results[0] as { error: { code?: string } };
    expect(refused.error.code).toBe("AI_ACCESS_LEVEL_EXCEEDED");

    state.results = [];
    site.routes.set("POST /command", () => ({
      status: 202,
      body: {
        message: "Waiting for approval.",
        operation: "posts.list",
        status: "held",
        exitCode: 5,
        approval: {
          id: "req-1",
          link: `${site.url}/admin/approvals/req-1`,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          state: "waiting",
        },
      },
    }));
    await mcpOnSite();
    const held = state.results[0] as { error: { message?: string } };
    expect(held.error.message).toContain(`${site.url}/admin/approvals/req-1`);
  });
});
