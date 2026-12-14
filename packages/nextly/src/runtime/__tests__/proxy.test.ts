import { afterEach, describe, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import type {
  PluginContext,
  PluginDefinition,
} from "../../plugins/plugin-context";
import {
  clearProxyHandlers,
  markProxyHandlersReady,
  registerProxyHandler,
} from "../../plugins/proxy/proxy-registry";
import type {
  PluginProxyHandler,
  ProxyAnswer,
} from "../../plugins/proxy/proxy-types";
import { setNextlyLogger } from "../../observability/logger";
import { REWRITE_HEADER } from "../../plugins/proxy/rewritten-request";
import { createNextlyProxy, type NextlyProxyDeps } from "../proxy";

const config = {} as SanitizedNextlyConfig;
const ctx = { logger: { error: vi.fn() } } as unknown as PluginContext;

/**
 * Stand-ins for `NextResponse.next` and `NextResponse.rewrite`, recording
 * what each was given.
 */
function fakeNext() {
  const calls: { request?: { headers: Headers } }[] = [];
  const rewrites: { url: string; request?: { headers: Headers } }[] = [];
  const deps: NextlyProxyDeps = {
    next: () => init => {
      calls.push(init ?? {});
      return new Response(null, { headers: { "x-middleware-next": "1" } });
    },
    rewrite: () => (url, init) => {
      rewrites.push({ url: url.href, ...init });
      return new Response(null, {
        headers: { "x-middleware-rewrite": url.href },
      });
    },
    start: async () => undefined,
  };
  return { deps, calls, rewrites };
}

/** A handler answering `answer`, registered and ready, as a finished start leaves it. */
function answering(answer: ProxyAnswer | undefined): void {
  registerProxyHandler(
    { pluginName: "p", handler: { name: "h", handle: () => answer } },
    ctx
  );
  markProxyHandlersReady();
}

const request = () =>
  new Request("https://example.com/old?x=1", {
    headers: { cookie: "a=1" },
  });

afterEach(() => {
  clearProxyHandlers();
  vi.useRealTimers();
});

/** A copy handler as a plugin contributes it: it claims every `.md` address. */
const copyHandler: PluginProxyHandler = {
  name: "copies",
  claims: request => new URL(request.url).pathname.endsWith(".md"),
  handle: request =>
    new URL(request.url).pathname.endsWith(".md")
      ? { response: new Response("the copy", { status: 200 }) }
      : undefined,
};

/** A site's config whose one plugin contributes `handler`. */
function configWith(handler: PluginProxyHandler): SanitizedNextlyConfig {
  const plugin = {
    name: "p",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { proxy: [handler] },
  } as PluginDefinition;
  return { plugins: [plugin] } as unknown as SanitizedNextlyConfig;
}

/** A start that finishes, registering `handler`, only when told to. */
function startOnCue(handler: PluginProxyHandler) {
  let finish: () => void = () => undefined;
  const start = vi.fn(
    () =>
      new Promise<void>(resolve => {
        finish = () => {
          registerProxyHandler({ pluginName: "p", handler }, ctx);
          markProxyHandlersReady();
          resolve();
        };
      })
  );
  return { start, finish: () => finish() };
}

describe("the site's Proxy", () => {
  it("lets every request through where no plugin contributes a handler", async () => {
    const { deps, calls } = fakeNext();

    expect(await createNextlyProxy(config, deps)(request())).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("lets the request through where Nextly cannot start", async () => {
    // A start that fails never registers the handlers.
    const { deps } = fakeNext();
    deps.start = async () => {
      throw new Error("no database");
    };

    expect(await createNextlyProxy(config, deps)(request())).toBeUndefined();
  });

  it("never holds a request for a start still under way, and begins one", async () => {
    // Nothing registered yet: the start that registers the handlers runs.
    const { deps, calls } = fakeNext();
    const start = vi.fn(() => new Promise<never>(() => {}));
    deps.start = start;

    // Settles though the start never does: the page is served at once, and
    // the handlers apply from the first request after the start finishes.
    expect(await createNextlyProxy(config, deps)(request())).toBeUndefined();
    expect(start).toHaveBeenCalledWith(config);
    expect(calls).toEqual([]);
  });

  it("answers with a handler's response, carrying every handler's headers", async () => {
    answering({
      response: Response.redirect("https://example.com/new", 301),
      headers: { "x-robots-tag": "noindex" },
    });
    const { deps, calls } = fakeNext();

    const response = await createNextlyProxy(config, deps)(request());

    expect(response?.status).toBe(301);
    expect(response?.headers.get("location")).toBe("https://example.com/new");
    expect(response?.headers.get("x-robots-tag")).toBe("noindex");
    expect(calls).toEqual([]);
  });

  it("sets headers on the page it lets through", async () => {
    answering({ headers: { "x-robots-tag": "noindex" } });
    const { deps, calls } = fakeNext();

    const response = await createNextlyProxy(config, deps)(request());

    expect(response?.headers.get("x-middleware-next")).toBe("1");
    expect(response?.headers.get("x-robots-tag")).toBe("noindex");
    expect(calls).toEqual([{}]);
  });

  it("passes request headers on beside the request's own", async () => {
    answering({ requestHeaders: { "x-asked-for": "/old" } });
    const { deps, calls } = fakeNext();

    await createNextlyProxy(config, deps)(request());

    const forwarded = calls[0]?.request?.headers;
    expect(forwarded?.get("x-asked-for")).toBe("/old");
    expect(forwarded?.get("cookie")).toBe("a=1");
  });

  it("leaves the request untouched where every handler answers nothing", async () => {
    answering(undefined);
    answering({});
    const { deps, calls } = fakeNext();

    expect(await createNextlyProxy(config, deps)(request())).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("waits for a start under way on a request only a handler can answer, then answers it", async () => {
    // The first request of a cold server is for a page's plain-text copy:
    // no page serves it, so going on to the page would answer not found.
    const { deps, calls } = fakeNext();
    const { start, finish } = startOnCue(copyHandler);
    deps.start = start;

    const answering = createNextlyProxy(
      configWith(copyHandler),
      deps
    )(new Request("https://example.com/blog/hello.md"));
    await Promise.resolve();
    finish();
    const response = await answering;

    expect(start).toHaveBeenCalledTimes(1);
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe("the copy");
    expect(calls).toEqual([]);
  });

  it("asks a claimed request to come back where the start outlasts the wait, and keeps the start running", async () => {
    vi.useFakeTimers();
    const { deps } = fakeNext();
    deps.start = () => new Promise<never>(() => {});
    const waitUntil = vi.fn();

    const answering = createNextlyProxy(configWith(copyHandler), deps)(
      new Request("https://example.com/blog/hello.md"),
      { waitUntil }
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const response = await answering;

    expect(response?.status).toBe(503);
    expect(response?.headers.get("retry-after")).toBe("30");
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it("never holds a request no handler claims, and keeps the start it begins running", async () => {
    const { deps, calls } = fakeNext();
    deps.start = () => new Promise<never>(() => {});
    const waitUntil = vi.fn();

    expect(
      await createNextlyProxy(configWith(copyHandler), deps)(
        new Request("https://example.com/blog/hello"),
        { waitUntil }
      )
    ).toBeUndefined();
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("lets a claimed request through where Nextly cannot start", async () => {
    const { deps } = fakeNext();
    deps.start = async () => {
      throw new Error("no database");
    };

    expect(
      await createNextlyProxy(
        configWith(copyHandler),
        deps
      )(new Request("https://example.com/blog/hello.md"))
    ).toBeUndefined();
  });

  it("takes a claim that throws as no claim, and never holds the request", async () => {
    const { deps } = fakeNext();
    deps.start = () => new Promise<never>(() => {});
    const throwing: PluginProxyHandler = {
      ...copyHandler,
      claims: () => {
        throw new Error("broken claim");
      },
    };

    expect(
      await createNextlyProxy(
        configWith(throwing),
        deps
      )(new Request("https://example.com/blog/hello.md"))
    ).toBeUndefined();
  });
});

/** A copy handler that serves `.md` addresses from a route, with nothing started. */
const rewritingHandler: PluginProxyHandler = {
  name: "copies",
  answerBeforeStart: request =>
    new URL(request.url).pathname.endsWith(".md")
      ? { rewrite: `/admin/api/copies?path=${new URL(request.url).pathname}` }
      : undefined,
  handle: () => undefined,
};

describe("a handler's rewrite", () => {
  it("serves the request from the address it names, with every handler's headers", async () => {
    answering({
      rewrite: "/admin/api/copies?path=/old",
      headers: { "x-robots-tag": "noindex" },
      requestHeaders: { "x-asked-for": "/old" },
    });
    const { deps, calls, rewrites } = fakeNext();

    const response = await createNextlyProxy(config, deps)(request());

    expect(rewrites).toHaveLength(1);
    expect(rewrites[0]?.url).toBe(
      "https://example.com/admin/api/copies?path=/old"
    );
    // The request's own headers go on beside the added ones.
    expect(rewrites[0]?.request?.headers.get("x-asked-for")).toBe("/old");
    expect(rewrites[0]?.request?.headers.get("cookie")).toBe("a=1");
    // The address it names, for the route Next.js hands the visitor's own.
    expect(rewrites[0]?.request?.headers.get(REWRITE_HEADER)).toBe(
      "/admin/api/copies?path=/old"
    );
    expect(response?.headers.get("x-middleware-rewrite")).toBe(
      "https://example.com/admin/api/copies?path=/old"
    );
    expect(response?.headers.get("x-robots-tag")).toBe("noindex");
    // Never the page as well.
    expect(calls).toEqual([]);
  });

  it("names its address on the request over any the visitor sent", async () => {
    answering({ rewrite: "/admin/api/copies?path=/old" });
    const { deps, rewrites } = fakeNext();

    await createNextlyProxy(
      config,
      deps
    )(
      new Request("https://example.com/old", {
        headers: { [REWRITE_HEADER]: "/admin/api/copies?path=/secret" },
      })
    );

    expect(rewrites[0]?.request?.headers.get(REWRITE_HEADER)).toBe(
      "/admin/api/copies?path=/old"
    );
  });

  it("names nothing on a request it serves as the page", async () => {
    answering({ requestHeaders: { "x-asked-for": "/old" } });
    const { deps, calls } = fakeNext();

    await createNextlyProxy(config, deps)(request());

    expect(calls[0]?.request?.headers.has(REWRITE_HEADER)).toBe(false);
  });

  it("passes over a rewrite to another origin, serving the page", async () => {
    answering({ rewrite: "https://other.example/steal" });
    const { deps, calls, rewrites } = fakeNext();

    expect(await createNextlyProxy(config, deps)(request())).toBeUndefined();
    expect(rewrites).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("is answered before the start, at once, where a handler answers from the request alone", async () => {
    const { deps, calls, rewrites } = fakeNext();
    // A start that never finishes: the answer does not wait for it.
    const start = vi.fn(() => new Promise<never>(() => {}));
    deps.start = start;
    const waitUntil = vi.fn();

    const response = await createNextlyProxy(
      configWith(rewritingHandler),
      deps
    )(new Request("https://example.com/blog/hello.md"), { waitUntil });

    expect(rewrites.map(each => each.url)).toEqual([
      "https://example.com/admin/api/copies?path=/blog/hello.md",
    ]);
    expect(response?.headers.get("x-middleware-rewrite")).toBe(
      "https://example.com/admin/api/copies?path=/blog/hello.md"
    );
    expect(calls).toEqual([]);
    // The start is still begun, and kept running past the answer.
    expect(start).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it("leaves a request the early answer says nothing of as any other before the start", async () => {
    const { deps, rewrites } = fakeNext();
    deps.start = () => new Promise<never>(() => {});

    expect(
      await createNextlyProxy(
        configWith(rewritingHandler),
        deps
      )(new Request("https://example.com/blog/hello"))
    ).toBeUndefined();
    expect(rewrites).toEqual([]);
  });

  it("takes an early answer that throws as none, the claim still waiting for the start", async () => {
    const { deps, rewrites } = fakeNext();
    const throwing: PluginProxyHandler = {
      ...copyHandler,
      answerBeforeStart: () => {
        throw new Error("broken early answer");
      },
    };
    const { start, finish } = startOnCue(throwing);
    deps.start = start;

    const answering = createNextlyProxy(
      configWith(throwing),
      deps
    )(new Request("https://example.com/blog/hello.md"));
    await Promise.resolve();
    finish();
    const response = await answering;

    expect(await response?.text()).toBe("the copy");
    expect(rewrites).toEqual([]);
  });

  it("is never asked for once Nextly has started: handle answers, in plugin order", async () => {
    const early = vi.fn(() => ({ rewrite: "/admin/api/early" }));
    const handler: PluginProxyHandler = {
      name: "h",
      answerBeforeStart: early,
      handle: () => ({ response: new Response("from handle") }),
    };
    registerProxyHandler({ pluginName: "p", handler }, ctx);
    markProxyHandlersReady();
    const { deps, rewrites } = fakeNext();

    const response = await createNextlyProxy(
      configWith(handler),
      deps
    )(new Request("https://example.com/blog/hello.md"));

    expect(await response?.text()).toBe("from handle");
    expect(early).not.toHaveBeenCalled();
    expect(rewrites).toEqual([]);
  });
});

/**
 * A deployment whose environment the start refuses, such as a preview built
 * without a database, never starts Nextly. A rewrite to a route behind
 * Nextly would meet a Nextly that cannot answer, where the site's own page
 * at that address can.
 */
describe("an environment Nextly cannot start with", () => {
  /** A logger whose warnings the test reads. */
  function watchedLogger() {
    const warn = vi.fn();
    setNextlyLogger({ warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() });
    return warn;
  }

  afterEach(() => {
    setNextlyLogger(undefined);
  });

  it("lets an address an early answer would rewrite through to the page, starting nothing", async () => {
    const warn = watchedLogger();
    const { deps, calls, rewrites } = fakeNext();
    const start = vi.fn(async () => undefined);
    deps.start = start;
    const environmentProblems = vi.fn(async () => ["DATABASE_URL"]);
    deps.environmentProblems = environmentProblems;
    const proxy = createNextlyProxy(configWith(rewritingHandler), deps);

    for (let asked = 0; asked < 2; asked += 1) {
      expect(
        await proxy(new Request("https://example.com/blog/hello.md"))
      ).toBeUndefined();
    }

    // Served as the page, never rewritten into Nextly.
    expect(rewrites).toEqual([]);
    expect(calls).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    // Checked once, and said once, by the variable's name.
    expect(environmentProblems).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "proxy-environment-cannot-start",
        variables: ["DATABASE_URL"],
      })
    );
  });

  it("holds no request a handler claims, which would only wait for a start that cannot come", async () => {
    watchedLogger();
    const { deps } = fakeNext();
    // A start that never settles: a request waiting for it would hang.
    const start = vi.fn(() => new Promise<never>(() => {}));
    deps.start = start;
    deps.environmentProblems = async () => ["DATABASE_URL"];

    expect(
      await createNextlyProxy(
        configWith(copyHandler),
        deps
      )(new Request("https://example.com/blog/hello.md"))
    ).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });

  it("still answers early, and starts, where the environment can start Nextly", async () => {
    // The control: the same address and handler with nothing missing is
    // rewritten at once as before, so the case above is the check's doing.
    const warn = watchedLogger();
    const { deps, rewrites } = fakeNext();
    const start = vi.fn(() => new Promise<never>(() => {}));
    deps.start = start;
    deps.environmentProblems = async () => [];

    await createNextlyProxy(
      configWith(rewritingHandler),
      deps
    )(new Request("https://example.com/blog/hello.md"));

    expect(rewrites.map(each => each.url)).toEqual([
      "https://example.com/admin/api/copies?path=/blog/hello.md",
    ]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves the start to decide where the check itself fails", async () => {
    const { deps, rewrites } = fakeNext();
    deps.start = () => new Promise<never>(() => {});
    deps.environmentProblems = async () => {
      throw new Error("check unavailable");
    };

    await createNextlyProxy(
      configWith(rewritingHandler),
      deps
    )(new Request("https://example.com/blog/hello.md"));

    expect(rewrites.map(each => each.url)).toEqual([
      "https://example.com/admin/api/copies?path=/blog/hello.md",
    ]);
  });
});
