/**
 * The site's Proxy keeps every copy of the site but production out of search:
 * off production each answer it gives carries `X-Robots-Tag: noindex`,
 * whatever decided it, with Next.js's own `NextResponse`:
 *
 * - a request it would have let through untouched, before Nextly has started
 *   and once it has, with no handler at all;
 * - a page served with a handler's headers, a handler's rewrite and a
 *   handler's own response (a redirect, whose headers can't be changed);
 * - its own "still starting" answer to a request only a handler can answer;
 * - a handler's own `X-Robots-Tag`, which noindex replaces;
 * - inside `composeProxy`, the site's own answer, unless the site's Proxy sets
 *   `X-Robots-Tag` itself.
 *
 * On production nothing is added. The environment is the deploy's, read from
 * `NEXTLY_ENV` or the host's signal without starting Nextly: the start these
 * Proxies are given never finishes.
 */
import { NextResponse } from "next/server";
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
import {
  composeProxy,
  createNextlyProxy,
  type NextlyProxyDeps,
} from "../proxy";

const config = {} as SanitizedNextlyConfig;
const ctx = { logger: { error: vi.fn() } } as unknown as PluginContext;

/** Next.js's own responses, and a start that never finishes. */
function depsNeverStarting(): NextlyProxyDeps & {
  start: ReturnType<typeof vi.fn>;
} {
  return {
    next: () => init => NextResponse.next(init),
    rewrite: () => (url, init) => NextResponse.rewrite(url, init),
    start: vi.fn(() => new Promise<never>(() => {})),
  };
}

/** The deploy's environment, as `NEXTLY_ENV` or a host's signal says it. */
function environment(variables: { NEXTLY_ENV?: string; VERCEL_ENV?: string }) {
  vi.stubEnv("NEXTLY_ENV", variables.NEXTLY_ENV);
  vi.stubEnv("VERCEL_ENV", variables.VERCEL_ENV);
  vi.stubEnv("DATABASE_URL", undefined);
}

/** A handler answering `answer` for every request, registered and ready. */
function answering(answer: ProxyAnswer | undefined): void {
  registerProxyHandler(
    { pluginName: "p", handler: { name: "h", handle: () => answer } },
    ctx
  );
  markProxyHandlersReady();
}

const page = (path = "/blog/hello") =>
  new Request(`https://example.com${path}`, { headers: { cookie: "a=1" } });

const robotsTag = (response: Response | undefined) =>
  response?.headers.get("x-robots-tag") ?? null;

afterEach(() => {
  clearProxyHandlers();
  vi.unstubAllEnvs();
});

describe.each([
  { name: "staging", variables: { NEXTLY_ENV: "staging" } },
  { name: "local", variables: { NEXTLY_ENV: "local" } },
  { name: "a Vercel preview", variables: { VERCEL_ENV: "preview" } },
])("the Proxy on $name", ({ variables }) => {
  it("sends noindex on a page it would let through, before Nextly has started, and starts it", async () => {
    environment(variables);
    const deps = depsNeverStarting();

    const response = await createNextlyProxy(config, deps)(page());

    expect(response?.headers.get("x-middleware-next")).toBe("1");
    expect(robotsTag(response)).toBe("noindex");
    expect(deps.start).toHaveBeenCalledWith(config);
  });

  it("sends noindex on a page where no plugin contributes a handler", async () => {
    environment(variables);
    markProxyHandlersReady();

    const response = await createNextlyProxy(
      config,
      depsNeverStarting()
    )(page("/"));

    expect(response?.headers.get("x-middleware-next")).toBe("1");
    expect(robotsTag(response)).toBe("noindex");
  });

  it("sends noindex beside a handler's headers on the page it serves", async () => {
    environment(variables);
    answering({ headers: { "x-handled": "yes" } });

    const response = await createNextlyProxy(
      config,
      depsNeverStarting()
    )(page());

    expect(response?.headers.get("x-handled")).toBe("yes");
    expect(robotsTag(response)).toBe("noindex");
  });

  it("sends noindex on a handler's rewrite", async () => {
    environment(variables);
    answering({ rewrite: "/blog/hello/copy" });

    const response = await createNextlyProxy(
      config,
      depsNeverStarting()
    )(page("/blog/hello.md"));

    expect(response?.headers.get("x-middleware-rewrite")).toBe(
      "https://example.com/blog/hello/copy"
    );
    expect(robotsTag(response)).toBe("noindex");
  });

  it("sends noindex on a handler's own response, keeping its status and headers", async () => {
    environment(variables);
    answering({
      response: Response.redirect("https://example.com/new", 301),
    });

    const response = await createNextlyProxy(
      config,
      depsNeverStarting()
    )(page("/old"));

    expect(response?.status).toBe(301);
    expect(response?.headers.get("location")).toBe("https://example.com/new");
    expect(robotsTag(response)).toBe("noindex");
  });

  it("replaces a handler's own X-Robots-Tag with noindex", async () => {
    environment(variables);
    answering({ headers: { "X-Robots-Tag": "all" } });

    const response = await createNextlyProxy(
      config,
      depsNeverStarting()
    )(page());

    expect(robotsTag(response)).toBe("noindex");
  });

  it("sends noindex on its answer to a claimed request while Nextly is still starting", async () => {
    vi.useFakeTimers();
    try {
      environment(variables);
      const copies: PluginProxyHandler = {
        name: "copies",
        claims: () => true,
        handle: () => undefined,
      };
      const plugin = {
        name: "p",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: { proxy: [copies] },
      } as PluginDefinition;
      const answer = createNextlyProxy(
        { plugins: [plugin] } as unknown as SanitizedNextlyConfig,
        depsNeverStarting()
      )(page("/blog/hello.md"));
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await answer;

      expect(response?.status).toBe(503);
      expect(robotsTag(response)).toBe("noindex");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends noindex on the site's own answer inside composeProxy", async () => {
    environment(variables);
    markProxyHandlersReady();
    const site = vi.fn(() => {
      const response = NextResponse.next();
      response.cookies.set("consent", "granted");
      return response;
    });

    const response = await composeProxy(
      createNextlyProxy(config, depsNeverStarting()),
      site
    )(page(), {});

    expect(site).toHaveBeenCalledTimes(1);
    expect(response?.headers.get("set-cookie")).toContain("consent=granted");
    expect(robotsTag(response)).toBe("noindex");
  });

  it("keeps the X-Robots-Tag a site's own Proxy sets itself", async () => {
    environment(variables);
    markProxyHandlersReady();
    const site = () => {
      const response = NextResponse.next();
      response.headers.set("x-robots-tag", "noindex, nofollow");
      return response;
    };

    const response = await composeProxy(
      createNextlyProxy(config, depsNeverStarting()),
      site
    )(page(), {});

    expect(robotsTag(response)).toBe("noindex, nofollow");
  });
});

describe("the Proxy on production", () => {
  it.each([
    { name: "NEXTLY_ENV=production", variables: { NEXTLY_ENV: "production" } },
    {
      name: "a Vercel production deployment",
      variables: { VERCEL_ENV: "production" },
    },
  ])("adds nothing on $name", async ({ variables }) => {
    environment(variables);
    const before = await createNextlyProxy(config, depsNeverStarting())(page());
    answering({ headers: { "x-handled": "yes" } });
    const after = await createNextlyProxy(config, depsNeverStarting())(page());

    // Let through untouched before the start, as the Proxy has always done.
    expect(before).toBeUndefined();
    expect(after?.headers.get("x-handled")).toBe("yes");
    expect(robotsTag(after)).toBeNull();
  });
});
