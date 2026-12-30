import { createRequire } from "node:module";

import {
  McpServer,
  createMcpHandler,
  LATEST_PROTOCOL_VERSION,
} from "@modelcontextprotocol/server";
import type { PluginRoute, PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { CHANGING_TOOLS } from "../../limits/call-limits";
import { mcpPlugin } from "../../plugin";
import { whileServing } from "../caller";
import { buildServer } from "../endpoint";

const require = createRequire(import.meta.url);
const manifest = require("../../../package.json") as { version: string };

/**
 * The endpoint, exercised as a client reaches it.
 *
 * Through the plugin definition rather than the internals, because the thing
 * that has to hold is what an install serves: a handler that is correct and a
 * route that is not wired to it protects nothing.
 */
const ENDPOINT = "https://cms.example.com/admin/api/mcp";

function endpointRoutes(
  options: Parameters<typeof mcpPlugin>[0] = {}
): PluginRoute[] {
  const definition = mcpPlugin({
    enabled: true,
    allowedHosts: ["cms.example.com"],
    ...options,
  });
  return definition.contributes?.routes ?? [];
}

function routeFor(method: string, options?: Parameters<typeof mcpPlugin>[0]) {
  const route = endpointRoutes(options).find(r => r.method === method);
  if (!route) throw new Error(`no ${method} route contributed`);
  return route;
}

/**
 * A stand-in caller, which is all these cases need.
 *
 * The handler carries the context into the protocol layer rather than reading
 * it, so what matters here is that one is PRESENT. What a real one holds is
 * exercised by the integration suite, against a context core actually built.
 */
const SOME_CALLER = {} as PluginRouteContext;

function initializeBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test-client", version: "0.0.0" },
    },
  });
}

function initialize(headers: Record<string, string> = {}): Request {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: initializeBody(),
  });
}

/** The JSON-RPC error a 403 carries, whether the body is JSON or an SSE frame. */
async function errorOf(response: Response) {
  const text = await response.text();
  return JSON.parse(text) as {
    jsonrpc: string;
    id: unknown;
    error?: { code: number; message: string };
  };
}

describe("the endpoint refuses a request addressed somewhere else", () => {
  it("refuses a Host nobody published", async () => {
    // DNS rebinding: the attacker's own name is made to resolve here, so the
    // browser believes the page is same-origin and the Origin header agrees
    // with itself. The name it arrived under is the part that does not agree.
    const response = await routeFor("POST").handler(
      initialize({ host: "evil.example.com" }),
      SOME_CALLER
    );

    expect(response.status).toBe(403);
    const body = await errorOf(response);
    // The shape the transport specification names for this refusal.
    expect(body.error?.code).toBe(-32000);
    expect(body.id).toBeNull();
  });

  it("refuses a browser Origin nobody published", async () => {
    const response = await routeFor("POST").handler(
      initialize({
        host: "cms.example.com",
        origin: "https://evil.example.com",
      }),
      SOME_CALLER
    );

    expect(response.status).toBe(403);
    expect((await errorOf(response)).error?.code).toBe(-32000);
  });

  it("refuses the opaque origin a sandboxed page sends", async () => {
    // A `null` Origin is a value, not an absence, and it is what a sandboxed
    // iframe or a data: document sends. Treating it as "no browser involved"
    // would admit exactly the context that cannot be identified.
    const response = await routeFor("POST").handler(
      initialize({ host: "cms.example.com", origin: "null" }),
      SOME_CALLER
    );

    expect(response.status).toBe(403);
  });

  it("serves a request that reached a name the operator published", async () => {
    // The control on all three refusals. Without it, "the endpoint refuses" is
    // equally satisfied by an endpoint that refuses everything, which is what a
    // mis-parsed allowlist produces.
    const response = await routeFor("POST").handler(
      initialize({ host: "cms.example.com" }),
      SOME_CALLER
    );

    expect(response.status).toBe(200);
  });

  it("serves a browser on the site the operator published", async () => {
    // The case every refusal above needs beside it. Without it, "refuses the
    // wrong Origin" is equally satisfied by refusing EVERY Origin — which is
    // what an allowlist in the wrong shape produces, and which would lock out
    // every browser client on the configured site while looking like a working
    // guard. The refusals here all send no Origin or a foreign one, so none of
    // them can tell the two apart.
    const response = await routeFor("POST").handler(
      initialize({
        host: "cms.example.com",
        origin: "https://cms.example.com",
      }),
      SOME_CALLER
    );

    expect(response.status).toBe(200);
  });

  it("serves one when the operator configured a full origin, not a hostname", async () => {
    // The check compares HOSTNAMES and is port-agnostic, so an allowlist entry
    // carrying a scheme matches nothing. An operator pastes what is in their
    // address bar, so the entry is reduced to its hostname before it gets
    // there; handing the full origin straight through is what would refuse the
    // configured site.
    const response = await routeFor("POST", {
      allowedHosts: ["https://cms.example.com"],
    }).handler(
      initialize({
        host: "cms.example.com",
        origin: "https://cms.example.com",
      }),
      SOME_CALLER
    );

    expect(response.status).toBe(200);
  });

  it("serves a client that sends no Origin at all, which is every real one", async () => {
    // An MCP client is not a browser and sends no Origin. Refusing on absence
    // would be a guard that refuses every genuine caller and no attacker.
    const response = await routeFor("POST").handler(
      initialize({ host: "cms.example.com" }),
      SOME_CALLER
    );

    expect(response.status).toBe(200);
  });

  it("is what refuses, because the protocol library does not", async () => {
    // The reason this module exists, asserted rather than asserted about. The
    // library ships both checks and applies neither, so a handler wired
    // straight to a route answers a forged Host with 200. If that ever changes,
    // this goes red and the guard can be reconsidered — rather than staying
    // for a reason nobody can still check.
    const bare = createMcpHandler(
      () => new McpServer({ name: "bare", version: "0.0.0" })
    );
    try {
      const response = await bare.fetch(
        initialize({ host: "evil.example.com" })
      );
      expect(response.status).toBe(200);
    } finally {
      await bare.close();
    }
  });
});

describe("the endpoint speaks the protocol", () => {
  it("answers initialize as this install", async () => {
    const response = await routeFor("POST").handler(
      initialize({ host: "cms.example.com" }),
      SOME_CALLER
    );

    const text = await response.text();
    expect(text).toContain('"name":"nextly"');
    // Read from the manifest, so the version a client is told cannot drift from
    // the one that shipped.
    expect(text).toContain(`"version":"${manifest.version}"`);
  });

  it("advertises the tool capability, and nothing beyond tools", async () => {
    // This replaces an assertion that the server carried NO capabilities, which
    // was true while it exposed nothing and is not the claim worth making now
    // that it does. What still matters is the boundary: this server reads, so
    // it announces tools and neither resources nor prompts, and a capability
    // appearing here is a decision rather than a side effect.
    const response = await routeFor("POST").handler(
      initialize({ host: "cms.example.com" }),
      SOME_CALLER
    );

    const text = await response.text();
    expect(text).toContain('"capabilities":{"tools"');
    expect(text).not.toContain('"resources"');
    expect(text).not.toContain('"prompts"');
  });

  it("answers the removed session methods the way the revision says to", async () => {
    // GET and DELETE were the session operations. A server on this revision
    // replies 405 to both; leaving them unclaimed would hand an old client the
    // host application's own not-found, which reads as a wrong URL.
    for (const method of ["GET", "DELETE"]) {
      const response = await routeFor(method).handler(
        new Request(ENDPOINT, { method, headers: { host: "cms.example.com" } }),
        SOME_CALLER
      );

      expect(response.status, method).toBe(405);
    }
  });

  it("refuses on the address even where the protocol would have answered", async () => {
    // A `GET` is something the protocol has its own answer for, and the refusal
    // still wins. Status alone cannot say which ran first, though — see below.
    const response = await routeFor("GET").handler(
      new Request(ENDPOINT, {
        method: "GET",
        headers: { host: "evil.example.com" },
      }),
      SOME_CALLER
    );

    expect(response.status).toBe(403);
  });

  it("does not let the protocol read a request it refused", async () => {
    // What "before" means, observably. The protocol consumes the request body,
    // so an untouched body is proof it never saw this one — where a status code
    // is equally produced by a guard consulted afterwards and preferred.
    const refused = initialize({ host: "evil.example.com" });
    await routeFor("POST").handler(refused, SOME_CALLER);

    expect(refused.bodyUsed).toBe(false);

    // The control. Without it, an untouched body is equally satisfied by a
    // protocol that reads nothing at all, and the assertion above would hold
    // against a handler wired to nothing.
    const served = initialize({ host: "cms.example.com" });
    await routeFor("POST").handler(served, SOME_CALLER);

    expect(served.bodyUsed).toBe(true);
  });
});

describe("a request addressed somewhere else is counted", () => {
  /** A caller core authenticated by `authMethod`, and what was asked of its limits. */
  function counted(authMethod: "session" | "api-key", room: boolean) {
    const asked: unknown[] = [];
    const caller = {
      user: { id: "sara" },
      caller: {
        authMethod,
        ...(authMethod === "api-key" ? { apiKeyId: "key-1" } : {}),
      },
      limits: {
        reserve: async (entries: readonly unknown[]) => {
          asked.push(...entries);
          return room
            ? { status: "admitted", reservation: {} }
            : { status: "refused", retryAfterMs: 1_000, refusedBy: [] };
        },
      },
    } as unknown as PluginRouteContext;
    return { caller, asked };
  }
  const elsewhere = () => initialize({ host: "evil.example.com" });

  it("once for a signed-in person, and still refused, unread", async () => {
    const { caller, asked } = counted("session", true);
    const request = elsewhere();
    const response = await routeFor("POST").handler(request, caller);

    expect(response.status).toBe(403);
    expect(asked).toEqual([{ rule: "endpoint-requests", key: "person:sara" }]);
    expect(request.bodyUsed).toBe(false);
  });

  it("and answered 429 past the person's limit, unread", async () => {
    const { caller } = counted("session", false);
    const request = elsewhere();
    const response = await routeFor("POST").handler(request, caller);

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(request.bodyUsed).toBe(false);
  });

  it("not here for an API key, whose own limit has counted it", async () => {
    const { caller, asked } = counted("api-key", false);
    const response = await routeFor("POST").handler(elsewhere(), caller);

    expect(response.status).toBe(403);
    expect(asked).toEqual([]);
  });
});

describe("what the plugin contributes, and when", () => {
  it("claims one path for the three methods it answers", () => {
    const routes = endpointRoutes();

    expect(routes.map(r => r.method).sort()).toEqual(["DELETE", "GET", "POST"]);
    expect([...new Set(routes.map(r => r.path))]).toEqual(["/mcp"]);
    // At the address an operator publishes, not buried under this plugin's own
    // name in the plugin namespace.
    expect([...new Set(routes.map(r => r.mount))]).toEqual(["root"]);
  });

  it("leaves every route authenticated", () => {
    // `public` unset is what makes the route inherit the authentication every
    // other plugin route gets. Setting it would open the endpoint to anyone who
    // can reach the URL, and nothing else here would notice.
    expect(endpointRoutes().every(r => r.public === undefined)).toBe(true);
  });

  it("refuses a path that cannot address one endpoint", () => {
    // Caught where it is written, rather than as a 404 an operator has to
    // explain. Each of these produces a route that either never matches or
    // matches more than the one address this endpoint has.
    for (const bad of ["mcp", "/mcp/", "/agents/:id", "/"]) {
      expect(() => mcpPlugin({ enabled: true, path: bad }), bad).toThrow();
    }
  });

  it("accepts the shapes that DO address one endpoint", () => {
    // The control. Refusing everything satisfies the case above perfectly, and
    // would make the option unusable while looking like validation.
    for (const good of ["/mcp", "/agents/mcp", "/a/b/c"]) {
      expect(
        () => mcpPlugin({ enabled: true, path: good }),
        good
      ).not.toThrow();
    }
  });

  it("says which option is wrong and what it received", () => {
    // A refusal an operator cannot act on is a 404 with extra steps.
    expect(() => mcpPlugin({ enabled: true, path: "mcp" })).toThrow(/path/);
    expect(() => mcpPlugin({ enabled: true, path: "mcp" })).toThrow(/"mcp"/);
  });

  it("answers where an operator asks it to", () => {
    expect(endpointRoutes({ path: "/agents/mcp" }).map(r => r.path)).toEqual([
      "/agents/mcp",
      "/agents/mcp",
      "/agents/mcp",
    ]);
  });
});

describe("the tool list's order", () => {
  /** The tool names one freshly built endpoint lists, in the order it lists them. */
  async function listedByAFreshBuild(): Promise<string[]> {
    const response = await routeFor("POST").handler(
      new Request(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          host: "cms.example.com",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      SOME_CALLER
    );
    // The answer is one JSON body or one SSE frame, depending on how the
    // library chose to stream it; either way it carries one JSON-RPC message.
    const text = await response.text();
    const frame = text.split("\n").find(line => line.startsWith("data: "));
    const body = JSON.parse(frame ? frame.slice(6) : text) as {
      result?: { tools?: { name: string }[] };
    };
    return (body.result?.tools ?? []).map(tool => tool.name);
  }

  it("is the same fixed order on two separate builds", async () => {
    // Each call builds the plugin, its routes and its handler anew, as two
    // processes of one install would. An agent and a tool-list snapshot both
    // compare lists position by position, so the order is part of the answer.
    const first = await listedByAFreshBuild();
    const second = await listedByAFreshBuild();

    expect(first).toEqual([
      "get_initial_context",
      "get_workflow",
      "get_review_state",
      "list_waiting_for_review",
      "submit_for_review",
    ]);
    expect(second).toEqual(first);
  });
});

describe("a protocol server is only ever built for a caller", () => {
  const OPTIONS = {
    allowedHosts: ["cms.example.com"],
    path: "/mcp",
    version: "0.0.0-test",
  };

  it("refuses to build one when no caller is in scope", () => {
    // The fail-closed direction, asserted where it can actually be reached.
    // Serving a request always opens the window, so this branch is unreachable
    // through the endpoint today and a guard nobody has watched refuse is a
    // guard nobody has seen work. The first tool to read the caller inherits
    // this rather than establishing it.
    expect(() => buildServer(OPTIONS)).toThrow(/no caller is in scope/);
  });

  it("builds one inside a request, so the refusal is not blanket", async () => {
    // The discriminating control. Without it, "refuses outside a request" is
    // equally satisfied by a factory that refuses always, which would take the
    // endpoint down entirely while this file stayed green.
    const built = await whileServing(SOME_CALLER, async () =>
      buildServer(OPTIONS)
    );

    expect(built).toBeInstanceOf(McpServer);
  });
});

describe("the tools the endpoint counts as changes", () => {
  /** Every tool the endpoint registers, as it lists them. */
  async function listed() {
    const response = await routeFor("POST").handler(
      new Request(ENDPOINT, {
        method: "POST",
        headers: {
          host: "cms.example.com",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      SOME_CALLER
    );
    const text = await response.text();
    const body = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as {
      result: {
        tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
      };
    };
    return body.result.tools;
  }

  it("are every tool that isn't marked read-only, and no other", async () => {
    // A tool that writes and is missing from the set would be counted as a read.
    const tools = await listed();
    expect(tools.length).toBeGreaterThan(1);
    expect(
      tools
        .filter(tool => tool.annotations?.readOnlyHint !== true)
        .map(tool => tool.name)
        .sort()
    ).toEqual([...CHANGING_TOOLS].sort());
  });
});
