import { describe, expect, it } from "vitest";

import {
  checkRouteCsrf,
  publicCallerCredential,
  rateLimitClient,
  rateLimitKey,
  rateLimitProxyWarning,
  routeCsrfMode,
  routeDeclaresAccess,
  shouldNotStore,
  undeclaredRouteWarning,
  unkeyedAuthRouteWarnings,
  validateRouteOptions,
} from "../route-options";
import type { PluginRoute } from "../route-types";

function route(over: Partial<PluginRoute> = {}): PluginRoute {
  return {
    method: "POST",
    path: "/thing",
    handler: () => new Response("ok"),
    ...over,
  } as PluginRoute;
}

function request(
  method: string,
  headers: Record<string, string> = {}
): Request {
  return new Request("http://localhost/admin/api/plugins/x/thing", {
    method,
    headers,
  });
}

describe("publicCallerCredential", () => {
  it("reads an authenticating session as the automatic credential", () => {
    expect(
      publicCallerCredential(
        request("POST", { cookie: "nextly_session=x" }),
        true
      )
    ).toBe("cookie");
  });

  it("reads a session cookie that authenticates nobody as no credential", () => {
    // An expired or malformed cookie: holding its caller to the token a
    // signed-in caller owes refused a guest who could never have one.
    expect(
      publicCallerCredential(
        request("POST", { cookie: "nextly_session=x" }),
        false
      )
    ).toBe("none");
  });

  it("reads a Bearer token as a deliberate credential", () => {
    expect(
      publicCallerCredential(
        request("POST", { authorization: "Bearer k" }),
        false
      )
    ).toBe("bearer");
  });

  it.each([["bearer k"], ["BEARER k"], ["Bearer\tk"]])(
    "compares the Bearer scheme case-insensitively: %j",
    header => {
      expect(
        publicCallerCredential(
          request("POST", { authorization: header }),
          false
        )
      ).toBe("bearer");
    }
  );

  it.each([
    ["Basic dXNlcjpwYXNz"],
    ["Digest username=u"],
    ["Negotiate YIIG"],
    ["NTLM TlRMTVNTUAAB"],
    ["Cartkey abc"],
    ["Bearerish abc"],
    ["Bearer"],
  ])("reads any other Authorization header as no credential: %j", header => {
    // A browser attaches the HTTP authentication schemes on its own,
    // cross-site included; none of them shows the caller chose to send it.
    expect(
      publicCallerCredential(request("POST", { authorization: header }), false)
    ).toBe("none");
  });

  it("prefers the session over an Authorization header", () => {
    // The header may be ambient HTTP authentication the browser attached on
    // its own; the session cookie is what a handler would act on.
    expect(
      publicCallerCredential(
        request("POST", {
          authorization: "Bearer k",
          cookie: "nextly_session=x",
        }),
        true
      )
    ).toBe("cookie");
  });
});

describe("routeCsrfMode", () => {
  it("checks the ORIGIN by default for a cookie-authenticated write", () => {
    // The default a same-origin write without a token must pass.
    expect(routeCsrfMode(route(), request("POST"), "cookie")).toBe("origin");
  });

  it("requires a token when the route declares csrf: true", () => {
    expect(
      routeCsrfMode(route({ csrf: true }), request("POST"), "cookie")
    ).toBe("token");
  });

  it.each([["GET"], ["HEAD"]])("checks nothing on %s", method => {
    expect(
      routeCsrfMode(
        route({ csrf: true, method: method as never }),
        request(method),
        "cookie"
      )
    ).toBe("none");
  });

  it("checks nothing for an API-key caller", () => {
    // A browser cannot attach a Bearer token cross-site, so there is no
    // cross-site request to forge.
    expect(
      routeCsrfMode(route({ csrf: true }), request("POST"), "bearer")
    ).toBe("none");
  });

  it("refuses a cookie-authenticated write to a route that opted out", () => {
    // Without the check, a page the browser counts as same-site could make
    // the write with the signed-in user's cookie.
    expect(
      routeCsrfMode(route({ csrf: false }), request("POST"), "cookie")
    ).toBe("refuse");
  });

  it("refuses a cookie write to a public route that opted out regardless", () => {
    // Collection refuses the pair; a route that reached the dispatcher anyway
    // keeps the opt-out rather than falling back to the public default.
    expect(
      routeCsrfMode(
        route({ csrf: false, public: true }),
        request("POST"),
        "cookie"
      )
    ).toBe("refuse");
  });

  it("leaves other callers and reads alone on a route that opted out", () => {
    expect(
      routeCsrfMode(route({ csrf: false }), request("POST"), "bearer")
    ).toBe("none");
    expect(routeCsrfMode(route({ csrf: false }), request("POST"), "none")).toBe(
      "none"
    );
    expect(
      routeCsrfMode(
        route({ csrf: false, method: "GET" as never }),
        request("GET"),
        "cookie"
      )
    ).toBe("none");
  });

  it("checks nothing on a public route by default", () => {
    // A public route authenticated no one, so a session cookie on the
    // request says nothing about what admitted it.
    expect(
      routeCsrfMode(route({ public: true }), request("POST"), "cookie")
    ).toBe("none");
  });

  it("honors an explicit csrf on a public route", () => {
    // A public handler that resolves the session user and acts on them
    // declares the check; only session-cookie callers are asked for a token.
    expect(
      routeCsrfMode(
        route({ public: true, csrf: true }),
        request("POST"),
        "cookie"
      )
    ).toBe("token");
  });

  it("checks an anonymous caller's origin where the route declares csrf: true", () => {
    // A plugin's own cookie, such as a guest cart's id, rides along on a
    // cross-site post; the caller holds no token, so the origin is the check.
    expect(
      routeCsrfMode(
        route({ public: true, csrf: true }),
        request("POST"),
        "none"
      )
    ).toBe("origin");
  });

  it("checks nothing for an anonymous caller where the route leaves csrf unset", () => {
    // A webhook receiver takes cross-origin writes and leaves csrf unset.
    expect(
      routeCsrfMode(route({ public: true }), request("POST"), "none")
    ).toBe("none");
  });

  it("checks nothing for a Bearer caller where the route declares csrf: true", () => {
    expect(
      routeCsrfMode(
        route({ public: true, csrf: true }),
        request("POST"),
        "bearer"
      )
    ).toBe("none");
  });
});

describe("checkRouteCsrf: the default origin check", () => {
  /** A plugin page's own write: session and csrf cookies, same origin, no token. */
  function adminWrite(origin: string | null): Request {
    return new Request("http://localhost:3000/admin/api/plugins/x/thing", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "nextly_session=s; nextly_csrf=tok",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ name: "pattern" }),
    });
  }

  it("admits a same-origin write that sends no token", () => {
    // The separating case: token-by-default refused exactly this request,
    // so every plugin page writing without a token got 403.
    expect(
      checkRouteCsrf(
        route(),
        adminWrite("http://localhost:3000"),
        {},
        [],
        "cookie"
      ).valid
    ).toBe(true);
  });

  it("refuses the same write from another site", () => {
    // The control: an origin check that admitted everything would pass the
    // case above too.
    expect(
      checkRouteCsrf(
        route(),
        adminWrite("https://evil.example"),
        {},
        [],
        "cookie"
      )
    ).toEqual({ valid: false, error: "Invalid request origin" });
  });

  it("refuses a write that names no origin at all", () => {
    expect(
      checkRouteCsrf(route(), adminWrite(null), {}, [], "cookie").valid
    ).toBe(false);
  });

  it("admits a configured allowed origin", () => {
    expect(
      checkRouteCsrf(
        route(),
        adminWrite("https://admin.example"),
        {},
        ["https://admin.example"],
        "cookie"
      ).valid
    ).toBe(true);
  });

  it("still demands the token when the route declares csrf: true", () => {
    expect(
      checkRouteCsrf(
        route({ csrf: true }),
        adminWrite("http://localhost:3000"),
        {},
        [],
        "cookie"
      )
    ).toEqual({ valid: false, error: "Missing CSRF token", reason: "token" });
  });
});

describe("validateRouteOptions", () => {
  it("accepts csrf on a public route", () => {
    // Honored at runtime for cookie-carrying callers; the declaration is
    // how a public handler that resolves the session user protects itself.
    expect(
      validateRouteOptions(route({ csrf: true, public: true }))
    ).toBeNull();
  });

  it("refuses csrf: false on a public route", () => {
    expect(validateRouteOptions(route({ csrf: false, public: true }))).toMatch(
      /csrf: false cannot be combined with public: true/
    );
  });

  it("accepts csrf: false on a route that is not public", () => {
    // The control: a check refusing every opt-out would pass the case above.
    expect(validateRouteOptions(route({ csrf: false }))).toBeNull();
  });

  it("refuses a method outside the declared set, such as a lowercase one", () => {
    for (const method of ["post", "OPTIONS", undefined]) {
      expect(validateRouteOptions(route({ method: method as never }))).toMatch(
        /method must be one of GET, POST, PATCH, PUT, DELETE/
      );
    }
  });

  it("accepts every declared method", () => {
    for (const method of ["GET", "POST", "PATCH", "PUT", "DELETE"] as const) {
      expect(validateRouteOptions(route({ method }))).toBeNull();
    }
  });

  it("refuses a limitKey that is not a function, as a JavaScript plugin can give", () => {
    for (const limitKey of ["email", { handles: true }, null]) {
      expect(
        validateRouteOptions(
          route({ rateLimit: "auth", limitKey: limitKey as never })
        )
      ).toMatch(/limitKey must be a function/);
    }
  });

  it("accepts a function limitKey, and none at all", () => {
    // The control: a check refusing every limitKey would pass the case above.
    expect(
      validateRouteOptions(
        route({ rateLimit: "auth", limitKey: () => ({ handles: false }) })
      )
    ).toBeNull();
    expect(validateRouteOptions(route({ rateLimit: "auth" }))).toBeNull();
  });

  it("refuses rawBody on a method with no body", () => {
    expect(
      validateRouteOptions(route({ rawBody: true, method: "GET" }))
    ).toMatch(/rawBody/);
  });

  it("accepts the combinations that make sense", () => {
    expect(validateRouteOptions(route({ csrf: true }))).toBeNull();
    expect(validateRouteOptions(route({ rawBody: true }))).toBeNull();
    expect(validateRouteOptions(route({ rateLimit: "auth" }))).toBeNull();
    expect(validateRouteOptions(route({ public: true }))).toBeNull();
  });
});

describe("shouldNotStore", () => {
  it("is set when the route asks", () => {
    expect(shouldNotStore(route({ noStore: true }))).toBe(true);
  });

  it("is set for an auth-limited route whether or not it asked", () => {
    // Its responses describe an authentication attempt, which is never
    // cacheable — and a plugin should not have to remember that.
    expect(shouldNotStore(route({ rateLimit: "auth" }))).toBe(true);
  });

  it("is not set for an ordinary route", () => {
    expect(shouldNotStore(route())).toBe(false);
  });
});

describe("rateLimitKey", () => {
  it("namespaces the bucket by plugin", () => {
    expect(
      rateLimitKey(route({ rateLimit: "auth" }), "acme-auth", "1.2.3.4")
    ).toBe("plugin-auth-ip:acme-auth:/thing:1.2.3.4");
  });

  it("gives two plugins different buckets for the same caller", () => {
    // Sharing one would let either exhaust the other's budget.
    const a = rateLimitKey(route({ rateLimit: "auth" }), "a", "1.2.3.4");
    const b = rateLimitKey(route({ rateLimit: "auth" }), "b", "1.2.3.4");
    expect(a).not.toBe(b);
  });

  it("is distinct from the core auth bucket for the same IP", () => {
    expect(
      rateLimitKey(route({ rateLimit: "auth" }), "acme-auth", "1.2.3.4")
    ).not.toBe("auth-ip:1.2.3.4");
  });

  it("gives a general-limited route a bucket too", () => {
    // `general` is a public option on `PluginRoute.rateLimit`, and this
    // returned null for it — so a route declaring a valid documented value ran
    // with no limit whatsoever, which is the opposite of what declaring one
    // means. The fixture's default method is POST, so the bucket is the write
    // half of the read/write pair.
    expect(
      rateLimitKey(route({ rateLimit: "general" }), "acme-auth", "1.2.3.4")
    ).toBe("plugin-general-ip:acme-auth:/thing:1.2.3.4:write");
  });

  it("keeps the general and auth buckets apart", () => {
    // Ordinary traffic must not be able to spend the allowance that exists to
    // make password guessing expensive.
    const auth = rateLimitKey(route({ rateLimit: "auth" }), "p", "1.2.3.4");
    const general = rateLimitKey(
      route({ rateLimit: "general" }),
      "p",
      "1.2.3.4"
    );
    expect(auth).not.toBe(general);
  });

  it("is null for a route that asked for no limit", () => {
    // The control: a key generated for every route would satisfy both tests
    // above while limiting routes that never opted in.
    expect(rateLimitKey(route(), "acme-auth", "1.2.3.4")).toBeNull();
  });

  it("keeps no bucket for a route whose handler counts its callers", () => {
    expect(
      rateLimitKey(route({ rateLimit: "handler" }), "acme", "1.2.3.4")
    ).toBeNull();
  });
});

describe("validateRouteOptions: the rate-limit mode", () => {
  it("refuses a mode outside the declared union", () => {
    // The union is a TypeScript guarantee; an unchecked JavaScript plugin
    // has none. A typo made `rateLimitKey` answer null and the route ran
    // with no limiter — silently losing the budget the author declared.
    const problem = validateRouteOptions(
      route({ rateLimit: "authn" as never })
    );
    expect(problem).toContain("rateLimit");
    expect(problem).toContain("authn");
  });

  it.each(["auth", "general", "handler"] as const)("accepts %s", mode => {
    // The control: every declared mode stays declarable.
    expect(validateRouteOptions(route({ rateLimit: mode }))).toBeNull();
  });

  it("accepts a route that declares no mode", () => {
    expect(validateRouteOptions(route())).toBeNull();
  });

  it.each([
    ["public", { public: true }],
    ["principal", { principal: { kind: "acme:customer" } }],
  ] as const)(
    "refuses a handler that counts its callers on a %s route",
    (option, over) => {
      // It takes a signed-in session out of the REST limit, and neither route
      // tells its handler which staff session that was.
      const problem = validateRouteOptions(
        route({ rateLimit: "handler", ...over } as Partial<PluginRoute>)
      );
      expect(problem).toContain('rateLimit: "handler"');
      expect(problem).toContain(option);
    }
  );
});

describe("rateLimitKey: reads and writes spend separate counters", () => {
  it("suffixes a general bucket by the read/write class", () => {
    // Reads and writes have separate configured limits, so one shared
    // counter let enough GETs raise the count past `writeLimit` and refuse
    // the next POST without a single write having been spent.
    const read = rateLimitKey(
      route({ method: "GET", rateLimit: "general" }),
      "a",
      "1.2.3.4"
    );
    const write = rateLimitKey(
      route({ method: "POST", rateLimit: "general" }),
      "a",
      "1.2.3.4"
    );
    expect(read).not.toBe(write);
    expect(read).toContain(":read");
    expect(write).toContain(":write");
  });

  it("keeps ONE auth bucket regardless of method", () => {
    // The auth allowance is a single guess-per-IP budget; splitting it by
    // method would multiply the attempts an attacker gets.
    const get = rateLimitKey(
      route({ method: "GET", rateLimit: "auth" }),
      "a",
      "1.2.3.4"
    );
    const post = rateLimitKey(
      route({ method: "POST", rateLimit: "auth" }),
      "a",
      "1.2.3.4"
    );
    expect(get).toBe(post);
  });
});

describe("routeCsrfMode with the resolved credential", () => {
  it("applies when the SESSION admitted the request, header notwithstanding", () => {
    // A browser can attach an Authorization header on its own (ambient HTTP
    // authentication); classifying by header presence then skipped CSRF for
    // a request whose session cookie was the credential that let it in.
    const req = request("POST", {
      authorization: "Basic dXNlcjpwYXNz",
      cookie: "nextly_session=x",
    });
    expect(routeCsrfMode(route({ csrf: true }), req, "cookie")).toBe("token");
  });

  it("still skips when the header actually authenticated", () => {
    expect(
      routeCsrfMode(
        route({ csrf: true }),
        request("POST", { authorization: "Bearer k" }),
        "bearer"
      )
    ).toBe("none");
  });
});

describe("checkRouteCsrf with the resolved credential", () => {
  it("VALIDATES the token when the session admitted the request", () => {
    // The preliminary check demanded CSRF using the resolved credential;
    // the validator recomputing it from headers returned valid without
    // looking — the bypass the outer fix existed to close, reopened inside.
    const req = request("POST", {
      authorization: "Basic dXNlcjpwYXNz",
      cookie: "nextly_csrf=tok",
      origin: "http://localhost:3000",
      "x-csrf-token": "tok",
    });
    const verdict = checkRouteCsrf(
      route({ csrf: true }),
      req,
      {},
      ["http://localhost:3000"],
      "cookie"
    );
    expect(verdict.valid).toBe(true);
  });

  it("refuses an anonymous cross-site write for its origin, not a token", () => {
    const req = request("POST", {
      cookie: "nextly_session=expired; cart_id=c1",
      origin: "https://evil.example",
    });
    expect(
      checkRouteCsrf(route({ public: true, csrf: true }), req, {}, [], "none")
    ).toEqual({ valid: false, error: "Invalid request origin" });
  });

  it("admits an anonymous same-origin write that sends no token", () => {
    const req = new Request("http://localhost/admin/api/plugins/x/thing", {
      method: "POST",
      headers: { origin: "http://localhost" },
    });
    expect(
      checkRouteCsrf(route({ public: true, csrf: true }), req, {}, [], "none")
    ).toEqual({ valid: true });
  });

  it("REFUSES when the session-admitted request carries no token", () => {
    const req = request("POST", {
      authorization: "Basic dXNlcjpwYXNz",
      cookie: "nextly_csrf=tok",
      origin: "http://localhost:3000",
    });
    const verdict = checkRouteCsrf(
      route({ csrf: true }),
      req,
      {},
      ["http://localhost:3000"],
      "cookie"
    );
    expect(verdict.valid).toBe(false);
  });
});

describe("rateLimitKey: one bucket per route", () => {
  it("gives two routes of one plugin different buckets", () => {
    // An SSO sign-in spends `authorize` and `callback`; sharing one bucket
    // made it cost two of the same budget.
    const authorize = rateLimitKey(
      route({ method: "GET", path: "/authorize", rateLimit: "auth" }),
      "acme-auth",
      "1.2.3.4"
    );
    const callback = rateLimitKey(
      route({ method: "GET", path: "/callback", rateLimit: "auth" }),
      "acme-auth",
      "1.2.3.4"
    );
    expect(authorize).not.toBe(callback);
  });

  it("gives one route the same bucket on every call", () => {
    // The control: a key that varied per call would never limit anything.
    const r = route({ path: "/callback", rateLimit: "auth" });
    expect(rateLimitKey(r, "acme-auth", "1.2.3.4")).toBe(
      rateLimitKey(r, "acme-auth", "1.2.3.4")
    );
  });

  it("puts a route's own allowance in a namespace of its own", () => {
    expect(
      rateLimitKey(
        route({ rateLimit: { max: 5, windowMs: 60_000 } }),
        "acme-auth",
        "1.2.3.4"
      )
    ).toBe("plugin-route-ip:acme-auth:/thing:1.2.3.4:POST");
  });
});

describe("rateLimitKey: a route's own allowance", () => {
  it("counts two methods on one path apart", () => {
    // Different limits on GET and POST must not share one counter, or the
    // looser method's traffic spends the stricter one's budget.
    const get = rateLimitKey(
      route({
        method: "GET",
        path: "/hook",
        rateLimit: { max: 1000, windowMs: 1 },
      }),
      "p",
      "1.2.3.4"
    );
    const post = rateLimitKey(
      route({
        method: "POST",
        path: "/hook",
        rateLimit: { max: 10, windowMs: 1 },
      }),
      "p",
      "1.2.3.4"
    );
    expect(get).not.toBe(post);
  });
});

describe("rateLimitClient", () => {
  it("counts two IPv6 addresses in one /64 as one client", () => {
    expect(rateLimitClient("2001:db8:1:2::a")).toBe(
      rateLimitClient("2001:db8:1:2:ffff:ffff:ffff:ffff")
    );
  });

  it("counts addresses in different /64s apart", () => {
    expect(rateLimitClient("2001:db8:1:2::a")).not.toBe(
      rateLimitClient("2001:db8:1:3::a")
    );
  });

  it("counts an IPv4 address by itself, mapped or not", () => {
    expect(rateLimitClient("203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitClient("::ffff:203.0.113.7")).toBe("203.0.113.7");
    // Two mapped IPv4 clients are not one /64.
    expect(rateLimitClient("::ffff:203.0.113.7")).not.toBe(
      rateLimitClient("::ffff:203.0.113.8")
    );
  });
});

describe("validateRouteOptions: a route's own allowance", () => {
  it("accepts positive integers", () => {
    expect(
      validateRouteOptions(route({ rateLimit: { max: 10, windowMs: 60_000 } }))
    ).toBeNull();
  });

  it.each([
    [{ max: 0, windowMs: 60_000 }],
    [{ max: 10, windowMs: -1 }],
    [{ max: 1.5, windowMs: 60_000 }],
    [{ max: 10 }],
    [{ max: 10, windowMs: 60_000, key: "ip" }],
  ])("refuses %j", allowance => {
    expect(
      validateRouteOptions(route({ rateLimit: allowance as never }))
    ).toContain("rateLimit");
  });
});

describe("rateLimitProxyWarning", () => {
  const limited = {
    fullPath: "/plugins/acme-auth/lookup",
    route: route({ method: "GET", rateLimit: "general" }),
  };
  const own = {
    fullPath: "/plugins/acme-auth/send",
    route: route({ rateLimit: { max: 3, windowMs: 60_000 } }),
  };
  const auth = {
    fullPath: "/plugins/acme-auth/callback",
    route: route({ method: "GET", rateLimit: "auth" }),
  };
  const open = { fullPath: "/plugins/acme-auth/info", route: route() };

  it("names each per-client limited route when the proxy is not trusted", () => {
    const warning = rateLimitProxyWarning([limited, own, auth, open], false);
    expect(warning).toContain("GET /plugins/acme-auth/lookup");
    expect(warning).toContain("POST /plugins/acme-auth/send");
    expect(warning).not.toContain("/info");
  });

  it("leaves auth routes out: they are counted per identity, not shared", () => {
    expect(rateLimitProxyWarning([auth], false)).toBeNull();
  });

  it("leaves out a route whose handler counts its callers: no address is read for it", () => {
    const handler = {
      fullPath: "/plugins/acme/door",
      route: route({ rateLimit: "handler" }),
    };
    expect(rateLimitProxyWarning([handler], false)).toBeNull();
  });

  it("says nothing when the proxy is trusted", () => {
    expect(rateLimitProxyWarning([limited], true)).toBeNull();
  });

  it("says nothing when no route is rate limited", () => {
    expect(rateLimitProxyWarning([open], false)).toBeNull();
  });
});

describe("unkeyedAuthRouteWarnings", () => {
  const unkeyed = {
    pluginName: "acme-auth",
    fullPath: "/plugins/acme-auth/callback",
    route: route({ method: "GET", rateLimit: "auth" }),
  };
  const keyed = {
    pluginName: "acme-auth",
    fullPath: "/plugins/acme-auth/start",
    route: route({
      rateLimit: "auth",
      limitKey: () => ({ handles: true, key: "k" }),
    }),
  };
  const general = {
    pluginName: "acme-auth",
    fullPath: "/plugins/acme-auth/lookup",
    route: route({ rateLimit: "general" }),
  };

  it("names each auth route without a limitKey, and only those", () => {
    const warnings = unkeyedAuthRouteWarnings([unkeyed, keyed, general], true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Plugin "acme-auth"');
    expect(warnings[0]).toContain("GET /plugins/acme-auth/callback");
    expect(warnings[0]).toContain("limitKey");
  });

  it("says nothing while the auth limiter is off", () => {
    expect(unkeyedAuthRouteWarnings([unkeyed], false)).toEqual([]);
  });
});

describe("what a route declares reaching it takes", () => {
  it("counts a permission, public, a principal, checksAccess: true or siteWide: false, and nothing else", () => {
    expect(routeDeclaresAccess(route({ requiredPermission: "read-x" }))).toBe(
      true
    );
    expect(routeDeclaresAccess(route({ public: true }))).toBe(true);
    expect(routeDeclaresAccess(route({ siteWide: false }))).toBe(true);
    expect(routeDeclaresAccess(route({ checksAccess: true }))).toBe(true);
    expect(routeDeclaresAccess(route())).toBe(false);
    expect(routeDeclaresAccess(route({ public: false }))).toBe(false);
  });

  it("refuses siteWide set to anything but false, or beside another declaration", () => {
    expect(
      validateRouteOptions(route({ siteWide: true as unknown as false }))
    ).toMatch(/only takes false/);
    expect(
      validateRouteOptions(
        route({ siteWide: false, requiredPermission: "read-x" })
      )
    ).toMatch(/cannot be combined/);
    expect(
      validateRouteOptions(route({ siteWide: false, public: true }))
    ).toMatch(/cannot be combined/);
    expect(validateRouteOptions(route({ siteWide: false }))).toBeNull();
    expect(
      validateRouteOptions(route({ checksAccess: false as unknown as true }))
    ).toMatch(/only takes true/);
    expect(
      validateRouteOptions(route({ checksAccess: true, siteWide: false }))
    ).toMatch(/cannot be combined/);
    expect(validateRouteOptions(route({ checksAccess: true }))).toBeNull();
  });

  it("names every undeclared route at startup, and none when all declare", () => {
    const entry = (over: Partial<PluginRoute>, path: string) => ({
      pluginName: "@acme/x",
      fullPath: path,
      route: route(over),
    });
    const warning = undeclaredRouteWarning([
      entry({}, "/plugins/@acme/x/a"),
      entry({ siteWide: false }, "/plugins/@acme/x/b"),
      entry({}, "/plugins/@acme/x/c"),
    ]);
    expect(warning).toMatch(/2 plugin route\(s\)/);
    expect(warning).toContain('"@acme/x" POST /plugins/@acme/x/a');
    expect(warning).toContain('"@acme/x" POST /plugins/@acme/x/c');
    expect(warning).not.toContain("/b");
    expect(
      undeclaredRouteWarning([entry({ public: true }, "/plugins/@acme/x/a")])
    ).toBeNull();
  });
});

describe("a route that takes AI apps' passes", () => {
  const acceptsPass: NonNullable<PluginRoute["acceptsPass"]> = {
    actsOnlyThroughAgent: true,
    audience: () => null,
    stands: async () => true,
    challenge: () => "Bearer",
  };
  const problem = (over: object) =>
    validateRouteOptions(route(over as Partial<PluginRoute>));

  it("is accepted with its author's word that the handler acts through the agent alone", () => {
    expect(problem({ checksAccess: true, acceptsPass })).toBeNull();
  });

  it("is refused without that word, so none takes a pass by accident", () => {
    for (const word of [undefined, false, "true"]) {
      expect(
        problem({
          checksAccess: true,
          acceptsPass: { ...acceptsPass, actsOnlyThroughAgent: word },
        })
      ).toContain("actsOnlyThroughAgent: true");
    }
    expect(problem({ checksAccess: true, acceptsPass: null })).toContain(
      "actsOnlyThroughAgent: true"
    );
  });

  it("is refused where the handler doesn't judge each caller, or a part is missing", () => {
    expect(
      problem({ requiredPermission: "read-posts", acceptsPass })
    ).toContain("checksAccess: true");
    expect(problem({ siteWide: false, acceptsPass })).toContain(
      "checksAccess: true"
    );
    for (const part of ["audience", "stands", "challenge"]) {
      expect(
        problem({
          checksAccess: true,
          acceptsPass: { ...acceptsPass, [part]: undefined },
        })
      ).toContain(`acceptsPass.${part}`);
    }
  });
});
