/**
 * The Proxy handler for plain-text copies, and the route it sends a copy's
 * own address to. The handler reads nothing for a `.md` address: it rewrites
 * it to the copy route, which runs beside the site's database. The route
 * waits for the address record, asking the reader to come back once the
 * wait runs out rather than answering not found, and tries a failed
 * catch-up again; where it serves no copy, the page at the address answers,
 * as the Proxy once passed such a request on to it.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const record = vi.hoisted(() => ({ ready: false, waited: 0, holdersRead: 0 }));

vi.mock("../../address-record/catch-up", () => ({
  addressRecordReady: () => record.ready,
  // Waits for nothing here: the wait itself, which runs a failed catch-up
  // again, is the catch-up's own test's.
  addressRecordReadyWithin: async () => {
    record.waited += 1;
    return record.ready;
  },
}));

// The record holds no page at any address here: each read of it is the
// question whether the site serves a copy's address itself.
vi.mock("../../address-record/participant", () => ({
  addressHolders: async () => {
    record.holdersRead += 1;
    return [];
  },
  withAddressHolders: async (
    _ctx: unknown,
    _language: unknown,
    _paths: unknown,
    run: () => Promise<void>
  ) => run(),
}));

import {
  plainCopyProxyHandler,
  plainCopyResponse,
  prefersMarkdown,
} from "../ai-outputs";
import { RENDERING_HEADER } from "../rendered-fetch";

const SITE = "https://acme.example";

beforeEach(() => {
  record.waited = 0;
  record.holdersRead = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The copy route asked, as the Proxy's rewrite reaches it, for `path`. */
const routeRequest = (
  path: string | null,
  init: RequestInit = {},
  at = SITE
): Request => {
  const query = path === null ? "" : `?${new URLSearchParams({ path })}`;
  return new Request(`${at}/admin/api/plain-copy-files${query}`, init);
};

describe("a request at a copy's own address, in the Proxy", () => {
  it("is sent to the copy route, the address carried, waiting on no read", async () => {
    // A read of the settings that never comes back: the answer does not
    // wait for it.
    const readRules = vi.fn(() => new Promise<never>(() => {}));
    const handler = plainCopyProxyHandler({ readRules });
    const asked = new Request(`${SITE}/blog/hello.md`);
    const rewrite = {
      rewrite: "/admin/api/plain-copy-files?path=%2Fblog%2Fhello.md",
    };

    // Before Nextly has started, from the request alone.
    expect(handler.answerBeforeStart?.(asked)).toEqual(rewrite);
    // Once it has, the same, whether copies are on not yet known.
    expect(await handler.handle(asked, {} as PluginContext)).toEqual(rewrite);
    // Neither the record nor the wait for it were read.
    expect(record.holdersRead).toBe(0);
    expect(record.waited).toBe(0);
  });

  it("carries the query the address was asked with", () => {
    const handler = plainCopyProxyHandler({
      readRules: async () => ({ patterns: {} }),
    });
    expect(
      handler.answerBeforeStart?.(
        new Request(`${SITE}/docs/start.md?v=2`, { method: "HEAD" })
      )
    ).toEqual({
      rewrite: "/admin/api/plain-copy-files?path=%2Fdocs%2Fstart.md%3Fv%3D2",
    });
  });

  it("passes to the site a page the site's code builds at a copy's address", async () => {
    // A page built in code at `/guide.md`: the site's, whatever the record says.
    const handler = plainCopyProxyHandler({
      readRules: async () => ({ patterns: {}, plainTextCopies: true }),
      builtRoutes: () => [
        { path: "/guide.md", source: "built", route: "app/guide.md/page.tsx" },
      ],
    });
    const asked = new Request(`${SITE}/guide.md`);
    expect(await handler.handle(asked, {} as PluginContext)).toBeUndefined();
    // Before anything has started too.
    expect(handler.answerBeforeStart?.(asked)).toBeUndefined();
    expect(record.holdersRead).toBe(0);
  });

  it("passes a page's own address asked for by Accept to the page while the record is not ready, reading nothing", async () => {
    const readRules = vi.fn(async () => ({
      patterns: {},
      plainTextCopies: true,
    }));
    const handler = plainCopyProxyHandler({ readRules });
    const asked = new Request(`${SITE}/blog/hello`, {
      headers: { accept: "text/markdown" },
    });
    expect(await handler.handle(asked, {} as PluginContext)).toBeUndefined();
    // Never rewritten, before the start or after: the page's to answer.
    expect(handler.answerBeforeStart?.(asked)).toBeUndefined();
    expect(readRules).not.toHaveBeenCalled();
  });
});

describe("whether copies are on, as the Proxy knows it", () => {
  /** Lets the reads begun in the background settle. */
  const settled = () => new Promise(resolve => setTimeout(resolve, 0));
  const copy = () => new Request(`${SITE}/blog/hello.md`);
  const rewrite = {
    rewrite: "/admin/api/plain-copy-files?path=%2Fblog%2Fhello.md",
  };

  it("passes a .md address through, reading nothing for it, once copies are known to be off", async () => {
    // A site that keeps copies off and serves its own `.md` addresses.
    const readRules = vi.fn(async () => ({ patterns: {} }));
    const handler = plainCopyProxyHandler({ readRules });

    // Not known yet: sent to the copy route, which answers with the page.
    expect(await handler.handle(copy(), {} as PluginContext)).toEqual(rewrite);
    await settled();
    expect(readRules).toHaveBeenCalledTimes(1);

    // Known off: left to the site, before the start and after.
    expect(await handler.handle(copy(), {} as PluginContext)).toBeUndefined();
    expect(handler.answerBeforeStart?.(copy())).toBeUndefined();
    // No request read it again: the one read was the background's.
    expect(readRules).toHaveBeenCalledTimes(1);
    expect(record.holdersRead).toBe(0);
  });

  it("sends a .md address to the copy route once copies are known to be on", async () => {
    const readRules = vi.fn(async () => ({
      patterns: {},
      plainTextCopies: true,
    }));
    const handler = plainCopyProxyHandler({ readRules });
    await handler.handle(copy(), {} as PluginContext);
    await settled();

    expect(await handler.handle(copy(), {} as PluginContext)).toEqual(rewrite);
    expect(handler.answerBeforeStart?.(copy())).toEqual(rewrite);
    expect(readRules).toHaveBeenCalledTimes(1);
  });

  it("is read again only once a minute has passed, and a change then takes effect", async () => {
    let at = 1_000_000;
    let on = false;
    const readRules = vi.fn(async () => ({
      patterns: {},
      ...(on ? { plainTextCopies: true } : {}),
    }));
    const handler = plainCopyProxyHandler({ readRules }, undefined, () => at);
    await handler.handle(copy(), {} as PluginContext);
    await settled();
    expect(await handler.handle(copy(), {} as PluginContext)).toBeUndefined();

    // Switched on, and asked again within the minute: not read again.
    on = true;
    at += 59_000;
    expect(await handler.handle(copy(), {} as PluginContext)).toBeUndefined();
    await settled();
    expect(readRules).toHaveBeenCalledTimes(1);

    // Past the minute: read again in the background, the answer meanwhile
    // given from what was known, and the change seen from then on.
    at += 2_000;
    expect(await handler.handle(copy(), {} as PluginContext)).toBeUndefined();
    await settled();
    expect(readRules).toHaveBeenCalledTimes(2);
    expect(await handler.handle(copy(), {} as PluginContext)).toEqual(rewrite);
  });

  it("never holds a request for a read still under way, nor begins a second", async () => {
    let at = 0;
    const readRules = vi.fn(() => new Promise<never>(() => {}));
    const handler = plainCopyProxyHandler({ readRules }, undefined, () => at);

    expect(await handler.handle(copy(), {} as PluginContext)).toEqual(rewrite);
    at += 120_000;
    expect(await handler.handle(copy(), {} as PluginContext)).toEqual(rewrite);
    expect(readRules).toHaveBeenCalledTimes(1);
  });

  it("keeps what it knew where a read fails", async () => {
    let at = 0;
    let fail = false;
    const readRules = vi.fn(async () => {
      if (fail) throw new Error("connection reset");
      return { patterns: {} };
    });
    const handler = plainCopyProxyHandler({ readRules }, undefined, () => at);
    await handler.handle(copy(), {} as PluginContext);
    await settled();

    fail = true;
    at += 61_000;
    await handler.handle(copy(), {} as PluginContext);
    await settled();
    expect(readRules).toHaveBeenCalledTimes(2);
    expect(await handler.handle(copy(), {} as PluginContext)).toBeUndefined();
  });

  it("reads nothing for a page that asks for no copy", async () => {
    const readRules = vi.fn(async () => ({ patterns: {} }));
    const handler = plainCopyProxyHandler({ readRules });
    await handler.handle(
      new Request(`${SITE}/blog/hello`),
      {} as PluginContext
    );
    await settled();
    expect(readRules).not.toHaveBeenCalled();
  });
});

describe("an address that is not a copy's, in the Proxy", () => {
  it("is left alone, nothing waited for", async () => {
    const handler = plainCopyProxyHandler({
      readRules: async () => ({ patterns: {} }),
    });
    expect(
      await handler.handle(
        new Request(`${SITE}/blog/hello`),
        {} as PluginContext
      )
    ).toBeUndefined();
    expect(record.waited).toBe(0);
  });
});

describe("which requests are sent to the copy route", () => {
  it.each([
    ["a copy's own address", "/blog/hello.md", {}, "GET", true],
    ["a copy's own address, by HEAD", "/blog/hello.md", {}, "HEAD", true],
    // A page answers these itself.
    ["a page", "/blog/hello", {}, "GET", false],
    [
      "a page asked for as Markdown",
      "/blog/hello",
      { accept: "text/markdown" },
      "GET",
      false,
    ],
    ["a form posted to a .md address", "/blog/hello.md", {}, "POST", false],
    [
      "the page a copy is made from",
      "/blog/hello.md",
      { [RENDERING_HEADER]: "1" },
      "GET",
      false,
    ],
    // The app's own navigation to a page at a `.md` address, and its
    // prefetch: the page answers them as React Server Component payloads.
    ["an App Router navigation", "/blog/hello.md", { rsc: "1" }, "GET", false],
    [
      "an App Router prefetch",
      "/blog/hello.md",
      { rsc: "1", "next-router-prefetch": "1" },
      "GET",
      false,
    ],
  ])("%s: %s", (_, path, headers, method, rewritten) => {
    // Copies on, so nothing the handler learns leaves a copy to the site.
    const handler = plainCopyProxyHandler({
      readRules: async () => ({ patterns: {}, plainTextCopies: true }),
    });
    const answer = handler.answerBeforeStart?.(
      new Request(`${SITE}${path}`, { method, headers })
    );
    expect(answer?.rewrite !== undefined).toBe(rewritten);
    // Once Nextly has started, the same.
    return Promise.resolve(
      handler.handle(
        new Request(`${SITE}${path}`, { method, headers }),
        {} as PluginContext
      )
    ).then(started => {
      expect(started?.rewrite !== undefined).toBe(rewritten);
    });
    // Nothing is held for the start: the rewrite needs none.
    expect(handler.claims).toBeUndefined();
  });
});

describe("the copy route", () => {
  /** Rules with copies on, at the site's own address. */
  const copiesOn = async () => ({
    patterns: {},
    plainTextCopies: true,
    productionAddresses: [SITE],
  });

  it("asks the reader to come back while the record catches up, never kept, and tries a failed catch-up again", async () => {
    const readRules = vi.fn(copiesOn);
    const answer = await plainCopyResponse(
      routeRequest("/blog/hello.md"),
      {} as PluginContext,
      { readRules }
    );
    // Not the not-found page a reader may keep: the sitemap's answer while
    // the record catches up.
    expect(answer.status).toBe(503);
    expect(answer.headers.get("retry-after")).toBe("120");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    // The wait, which runs a failed catch-up again, was asked once.
    expect(record.waited).toBe(1);
    // Read while the record is not ready: whether copies are served, and
    // whether a page of the site holds the address.
    expect(readRules).toHaveBeenCalledTimes(1);
    expect(record.holdersRead).toBe(1);
  });

  it.each([
    ["no address", null],
    ["an address that is not a copy's", "/blog/hello"],
    ["no path", "blog/hello.md"],
    ["another host, by two slashes", "//other.example/x.md"],
    ["another host, by a backslash", "/\\other.example/x.md"],
    ["another origin, whole", "https://other.example/x.md"],
  ])("answers not found for %s, fetching nothing", async (_, path) => {
    const fetched = vi.spyOn(globalThis, "fetch");
    const answer = await plainCopyResponse(
      routeRequest(path),
      {} as PluginContext,
      { readRules: copiesOn }
    );
    expect(answer.status).toBe(404);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("answers with the page at the address where copies are off, as the site serves it", async () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("# The site's own notes", {
        status: 200,
        headers: {
          "content-type": "text/markdown",
          "cache-control": "public, max-age=60",
          "content-encoding": "gzip",
          "set-cookie": "seen=1; Path=/",
        },
      })
    );
    const answer = await plainCopyResponse(
      routeRequest("/notes/readme.md?v=2", {
        headers: {
          accept: "text/markdown",
          cookie: "consent=granted",
          authorization: "Bearer visitor",
        },
      }),
      {} as PluginContext,
      { readRules: async () => ({ patterns: {}, productionAddresses: [SITE] }) }
    );

    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("# The site's own notes");
    expect(answer.headers.get("content-type")).toBe("text/markdown");
    expect(answer.headers.get("cache-control")).toBe("public, max-age=60");
    expect(answer.headers.getSetCookie()).toEqual(["seen=1; Path=/"]);
    // How it travelled to the route is not passed on.
    expect(answer.headers.has("content-encoding")).toBe(false);
    // Asked at the site's own address, as a copy's page is, with the
    // visitor's own reading headers and nothing more.
    expect(fetched).toHaveBeenCalledTimes(1);
    const [address, init] = fetched.mock.calls[0] ?? [];
    expect(String(address)).toBe(`${SITE}/notes/readme.md?v=2`);
    const sent = new Headers(init?.headers);
    expect(sent.get(RENDERING_HEADER)).toBe("1");
    expect(sent.get("accept")).toBe("text/markdown");
    expect(sent.get("cookie")).toBe("consent=granted");
    expect(sent.has("authorization")).toBe(false);
    expect(init?.redirect).toBe("manual");
    // Copies off: nothing of the record was read or waited for.
    expect(record.waited).toBe(0);
  });

  it("answers HEAD with the page's status and headers alone", async () => {
    // A server that sends a body to HEAD all the same: the route never does.
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<p>Not found</p>", {
        status: 404,
        headers: { "content-type": "text/html" },
      })
    );
    const answer = await plainCopyResponse(
      routeRequest("/notes/missing.md", { method: "HEAD" }),
      {} as PluginContext,
      { readRules: async () => ({ patterns: {}, productionAddresses: [SITE] }) }
    );
    expect(answer.status).toBe(404);
    expect(answer.headers.get("content-type")).toBe("text/html");
    expect(answer.body).toBeNull();
    const init = vi.mocked(globalThis.fetch).mock.calls[0]?.[1];
    expect(init?.method).toBe("HEAD");
  });

  it("never fetches another host through a path that resolves to two slashes", async () => {
    // `..` folds the path to `//attacker.example/steal.md`, which is still on
    // the site's origin as a path but names another host as an address.
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("page", { status: 200 }));
    const answer = await plainCopyResponse(
      routeRequest("/x/..//attacker.example/steal.md"),
      {} as PluginContext,
      { readRules: async () => ({ patterns: {}, productionAddresses: [SITE] }) }
    );
    for (const [address] of fetched.mock.calls) {
      expect(new URL(String(address)).origin).toBe(SITE);
    }
    expect(answer.status).toBe(404);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("never fetches a host a request names: not found where the site names no address of its own", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    const answer = await plainCopyResponse(
      routeRequest("/notes/readme.md", {}, "https://anyone.example"),
      {} as PluginContext,
      { readRules: async () => ({ patterns: {} }) }
    );
    expect(answer.status).toBe(404);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("asks the reader to come back where the page cannot be reached", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("refused"));
    const answer = await plainCopyResponse(
      routeRequest("/notes/readme.md"),
      {} as PluginContext,
      { readRules: async () => ({ patterns: {}, productionAddresses: [SITE] }) }
    );
    expect(answer.status).toBe(503);
    expect(answer.headers.get("cache-control")).toBe("no-store");
  });
});

describe("a page's own address", () => {
  it("is left alone, nothing read, unless the request asks for Markdown", async () => {
    record.ready = true;
    try {
      const readRules = vi.fn(async () => ({
        patterns: {},
        plainTextCopies: true,
      }));
      const handler = plainCopyProxyHandler({ readRules });
      const answer = await handler.handle(
        new Request("https://acme.example/blog/hello", {
          headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
        }),
        {} as PluginContext
      );
      expect(answer).toBeUndefined();
      expect(readRules).not.toHaveBeenCalled();
    } finally {
      record.ready = false;
    }
  });
});

describe("whether a request asks for Markdown over HTML", () => {
  it.each([
    // As coding agents send it: Markdown named first, at the same weight.
    ["text/markdown, text/html, */*", true],
    ["text/markdown,text/html;q=0.9,*/*;q=0.8", true],
    [
      "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1",
      true,
    ],
    ["text/markdown", true],
    // As browsers and other readers send it.
    ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", false],
    ["*/*", false],
    ["text/html, text/markdown", false],
    ["text/html;q=1, text/markdown;q=0.5", false],
    // Named only to refuse it.
    ["text/markdown;q=0, text/html", false],
    ["text/markdown;q=0.0", false],
    // HTML weighted through a wildcard, as specifically as it is named.
    ["text/markdown;q=0.1, */*;q=1", false],
    ["text/markdown;q=0.5, text/*;q=0.8", false],
    ["text/*, text/markdown", false],
    ["text/markdown, */*;q=0.1", true],
    ["text/markdown;q=0.9, text/*;q=0.8, text/html;q=0.5", true],
  ])("%s: %s", (accept, asks) => {
    expect(prefersMarkdown(accept)).toBe(asks);
  });

  it("is no where the request names no types", () => {
    expect(prefersMarkdown(null)).toBe(false);
    expect(prefersMarkdown("")).toBe(false);
  });
});
