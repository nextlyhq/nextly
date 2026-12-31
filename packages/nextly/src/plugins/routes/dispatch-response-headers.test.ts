/**
 * What a plugin route's response says about itself, beyond its body.
 *
 * Two properties the plugin author cannot supply and should not have to. The
 * headers that carry them are internal to this package, so a plugin cannot
 * import either one — a plugin that wanted them would have to hardcode a
 * private string, which is the same defect one indirection along.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../auth/middleware", () => ({
  requireAuthentication: vi.fn(),
  requirePermission: vi.fn(),
  isErrorResponse: (x: unknown) =>
    !!x && typeof x === "object" && "statusCode" in x,
}));

import { requireAuthentication } from "../../auth/middleware";
import {
  SKIP_TIMEZONE_FORMAT_HEADER,
  withTimezoneFormatting,
} from "../../shared/lib/date-formatting";
import type { PluginContext } from "../plugin-context";

import { runPluginRoute } from "./dispatch";
import type { RouteMatch } from "./route-registry";
import type { PluginRoute } from "./route-types";

const reqAuth = vi.mocked(requireAuthentication);

const baseCtx = {
  self: { name: "@a/x", collections: {}, singles: {} },
  logger: { info() {}, warn() {}, error() {} },
} as unknown as PluginContext;

/** A body whose OPAQUE text happens to look like a timestamp, beside a timestamp key. */
const opaque = {
  items: [
    {
      props: { heading: "2026-09-08T12:34Z", createdAt: "2026-09-08T12:34:56" },
    },
  ],
};

function route(extra: Partial<PluginRoute>): PluginRoute {
  return {
    siteWide: false,
    method: "GET",
    path: "/r",
    handler: () => Response.json(opaque),
    ...extra,
  } as PluginRoute;
}
function match(r: PluginRoute): RouteMatch {
  return { pluginName: "@a/x", route: r, baseCtx, params: {} };
}
const req = () => new Request("http://x/api/plugins/@a/x/r");
const okAuth = { userId: "u1", userEmail: "u1@x.com", userName: "U" };

beforeEach(() => {
  reqAuth.mockReset();
});

describe("a plugin route's body is opaque to the framework", () => {
  it("REWRITES an unmarked body, which is what makes the marker matter", async () => {
    // The positive control, and it is the whole reason the test below means
    // anything: the formatter walks nested values and re-renders the value
    // under a key its timestamp pattern recognises — `createdAt` here — while
    // the date-looking `heading` beside it is kept as stored. Without this,
    // an assertion that a marked body is unchanged is equally satisfied by a
    // formatter that changes nothing at all.
    const formatted = await withTimezoneFormatting(Response.json(opaque));

    const body = (await formatted.json()) as typeof opaque;
    expect(body).not.toEqual(opaque);
    expect(body.items[0].props.heading).toBe(opaque.items[0].props.heading);
    expect(body.items[0].props.createdAt).not.toBe(
      opaque.items[0].props.createdAt
    );
  });

  it("leaves a plugin's own JSON exactly as the plugin wrote it", async () => {
    // A plugin's body is whatever that plugin defined; the framework knows
    // nothing about its shape. A route that has not asked for timestamp
    // formatting is marked opaque, so even its timestamp-keyed values reach
    // the editor exactly as written — a block prop holding text like the one
    // above survives verbatim instead of being silently rewritten before it
    // is shown and saved back.
    reqAuth.mockResolvedValue(okAuth as never);

    const res = await runPluginRoute(req(), match(route({})));
    const formatted = await withTimezoneFormatting(res);

    expect(await formatted.json()).toEqual(opaque);
  });
});

describe("a route that ASKS for timestamp formatting is judged by the key rule", () => {
  it("re-renders its timestamp keys and keeps everything else", async () => {
    // The default is unformatted; `formatTimestamps` is the route opting in,
    // the way a route answering with collection documents does. Opting in
    // removes the opaque mark, so the response pass judges the body by the
    // same rule any built-in read is judged by — recognised keys re-render,
    // and the date-looking text the pattern does not recognise is kept.
    reqAuth.mockResolvedValue(okAuth as never);

    const res = await runPluginRoute(
      req(),
      match(route({ formatTimestamps: true }))
    );
    expect(res.headers.get(SKIP_TIMEZONE_FORMAT_HEADER)).toBeNull();

    const formatted = await withTimezoneFormatting(res);
    const body = (await formatted.json()) as typeof opaque;

    expect(body.items[0].props.createdAt).not.toBe(
      opaque.items[0].props.createdAt
    );
    expect(body.items[0].props.heading).toBe(opaque.items[0].props.heading);
  });
});

describe("what a plugin route already said is kept", () => {
  it("adds Cookie to what the response already varies on", async () => {
    // Replacing it was the defect: a response varying on `Accept-Language`
    // became one varying only on `Cookie`, so a cache could answer a second
    // language out of the first one's stored copy — same session, wrong
    // representation.
    reqAuth.mockResolvedValue(okAuth as never);
    const varied = route({
      handler: () =>
        Response.json(opaque, {
          headers: { Vary: "Accept-Language", "Cache-Control": "no-transform" },
        }),
    });

    const res = await runPluginRoute(req(), match(varied));

    const vary = (res.headers.get("Vary") ?? "").toLowerCase();
    expect(vary).toContain("accept-language");
    expect(vary).toContain("cookie");
  });

  it("keeps a directive that is orthogonal to privacy", async () => {
    // `no-transform` forbids a proxy rewriting the body, which remains true
    // whether or not a cache may store the response. A handler that asked for
    // it had a reason this boundary does not know.
    reqAuth.mockResolvedValue(okAuth as never);
    const varied = route({
      handler: () =>
        Response.json(opaque, {
          headers: { "Cache-Control": "no-transform, max-age=60" },
        }),
    });

    const res = await runPluginRoute(req(), match(varied));

    const cc = (res.headers.get("Cache-Control") ?? "").toLowerCase();
    expect(cc).toContain("private");
    expect(cc).toContain("no-store");
    expect(cc).toContain("no-transform");
    // And the directive that CONTRADICTS no-store does not survive beside it.
    expect(cc).not.toContain("max-age");
  });

  it("keeps a QUOTED directive whole rather than splitting inside it", async () => {
    // `private="Set-Cookie, X-User"` is ONE field-qualified directive. Splitting
    // on every comma made it two: the first was discarded as `private` and the
    // second survived as the fragment `X-User"`, so the header this boundary
    // emitted was malformed — measured, `private, no-store, X-User"` — and a
    // strict intermediary may reject it along with the privacy directives it
    // was carrying.
    reqAuth.mockResolvedValue(okAuth as never);
    const quoted = route({
      handler: () =>
        Response.json(opaque, {
          headers: {
            "Cache-Control": 'private="Set-Cookie, X-User", no-transform',
          },
        }),
    });

    const res = await runPluginRoute(req(), match(quoted));

    const cc = res.headers.get("Cache-Control") ?? "";
    // No dangling fragment, and no unbalanced quote.
    expect(cc).not.toContain('X-User"');
    expect((cc.match(/"/g) ?? []).length % 2).toBe(0);
    // The directive beside it still survives, so this is not "drop everything".
    expect(cc).toContain("no-transform");
    expect(cc).toContain("no-store");
  });

  it("varies on the API KEY as well as the cookie", async () => {
    // A non-public plugin route accepts `Authorization: Bearer` — an API key,
    // carrying its own user, roles and permissions. Naming only the cookie
    // gives two different keys the same cache key, so an intermediary that
    // stores despite `no-store` can replay the first key's answer to the
    // second.
    reqAuth.mockResolvedValue(okAuth as never);

    const res = await runPluginRoute(req(), match(route({})));

    const vary = (res.headers.get("Vary") ?? "").toLowerCase();
    expect(vary).toContain("cookie");
    expect(vary).toContain("authorization");
  });
});

describe("an authenticated plugin route answers ONE session", () => {
  it("marks the answer private, so a shared cache cannot replay it", async () => {
    // The rows depend on the caller's own access, so a shared proxy holding
    // one authorized answer would serve it to the next request without the
    // authentication check running again.
    reqAuth.mockResolvedValue(okAuth as never);

    const res = await runPluginRoute(req(), match(route({})));

    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Vary")).toContain("Cookie");
  });

  it("marks the REFUSAL too, which is the direction that looks like a gate", async () => {
    // A cached 401 replayed to a request that DOES carry a session is the same
    // defect pointing the other way, and it reads as the gate working.
    reqAuth.mockResolvedValue({ statusCode: 401 } as never);

    const res = await runPluginRoute(req(), match(route({})));

    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Vary")).toContain("Cookie");
  });

  it("leaves a PUBLIC route cacheable, because its answer is not one caller's", async () => {
    // The counterpart, and the reason this is decided from `public` rather
    // than applied to every plugin response: a public route serves the same
    // bytes to everyone, and forcing `no-store` on it would throw away caching
    // the plugin is entitled to.
    const res = await runPluginRoute(req(), match(route({ public: true })));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBeNull();
  });

  it("overrides a PUBLIC route's own cacheable header when no-store was asked for", async () => {
    // A public route never reaches the session-cache override above, so this
    // boundary is the only thing that can apply `no-store` to it. Treating a
    // handler-supplied `Cache-Control` as authoritative meant an auth route
    // answering `public, max-age=300` kept it, and a shared proxy was then
    // free to cache an authentication response or redirect that the route
    // option promises is never cacheable.
    const cacheable = route({
      public: true,
      noStore: true,
      handler: () =>
        Response.json(opaque, {
          headers: { "Cache-Control": "public, max-age=300" },
        }),
    });

    const res = await runPluginRoute(req(), match(cacheable));

    const cc = (res.headers.get("Cache-Control") ?? "").toLowerCase();
    expect(cc).toContain("no-store");
    expect(cc).not.toContain("max-age");
  });

  it("leaves a public route that did NOT ask for no-store alone", async () => {
    // The control. Overriding unconditionally would satisfy the test above
    // while making every cacheable public plugin route uncacheable.
    const cacheable = route({
      public: true,
      handler: () =>
        Response.json(opaque, {
          headers: { "Cache-Control": "public, max-age=300" },
        }),
    });

    const res = await runPluginRoute(req(), match(cacheable));

    const cc = (res.headers.get("Cache-Control") ?? "").toLowerCase();
    expect(cc).toContain("max-age=300");
    expect(cc).not.toContain("no-store");
  });
});
