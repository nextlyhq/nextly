/**
 * The admin's pages refuse to be framed by another site: every admin page
 * (the approvals page among them) carries `X-Frame-Options: SAMEORIGIN`,
 * through the header rules every Nextly app's `next.config` sends
 * (`nextlyUploadHeaders`, which `withNextly` adds), and a
 * `frame-ancestors` policy only where the site sets `adminFrameAncestors`.
 * The rule comes first, so the site's own rules for either header override
 * it, but on the pages nobody may frame, under `/admin/alone/`: those carry
 * `frame-ancestors 'none'` and `X-Frame-Options: DENY` whatever the site's
 * other rules say, with the site's own policy kept beside. Read through Next.js's own matcher and condition check, so a rule
 * counts as applying exactly where Next.js would apply it; the site's own
 * pages and the API handler are checked to carry nothing new.
 */
import { checkCustomRoutes } from "next/dist/lib/load-custom-routes.js";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match.js";
import {
  compileNonPath,
  matchHas,
} from "next/dist/shared/lib/router/utils/prepare-destination.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nextlyUploadHeaders, withNextly } from "../next";

type Condition = { type: "header"; key: string; value?: string };
type HeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
  has?: Condition[];
  missing?: Condition[];
};

/** How Next.js compiles a header rule's source: a slash at the end allowed, unnamed parameters left out. */
const AS_A_HEADER_RULE = {
  strict: true,
  removeUnnamedParams: true,
  regexModifier: (compiled: string) => compiled.replace(/\$$/, "(?:\\/)?$"),
};

/**
 * The headers Next.js sends for `path` under `rules`, for a request carrying
 * `requestHeaders`: every matching rule, later rules winning, as the
 * Next.js `headers()` docs say, each value filled in by Next.js's own code
 * with what the address and the conditions name.
 */
function sentFor(
  rules: HeaderRule[],
  path: string,
  requestHeaders: Record<string, string> = {}
): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const rule of rules) {
    const matched = getPathMatch(rule.source, AS_A_HEADER_RULE)(path);
    if (matched === false) continue;
    // Next.js's own check of `has` and `missing`, which reads only the
    // request's headers for header conditions.
    const request = { headers: requestHeaders };
    const held = matchHas(request, {}, rule.has, rule.missing);
    if (held === false) continue;
    const params = { ...matched, ...held };
    for (const { key, value } of rule.headers) {
      sent[key] =
        Object.keys(params).length > 0 ? compileNonPath(value, params) : value;
    }
  }
  return sent;
}

/** The rules a config wrapped in `withNextly` sends. */
async function wrappedRules(
  config: Record<string, unknown>,
  options?: Parameters<typeof withNextly>[1]
): Promise<HeaderRule[]> {
  const wrapped = withNextly(config, options) as {
    headers: () => Promise<HeaderRule[]>;
  };
  return wrapped.headers();
}

/** Clears the Cache Components warning these configs queue, unsent. */
afterEach(() => {
  const holder = globalThis as Record<symbol, { timer?: unknown } | undefined>;
  for (const key of [
    Symbol.for("nextly/cache-components-queued-warnings"),
    Symbol.for("nextly/cache-components-off-warned"),
  ]) {
    const held = holder[key];
    if (held && typeof held === "object" && "timer" in held) {
      clearTimeout(held.timer as ReturnType<typeof setTimeout>);
    }
    delete holder[key];
  }
});

const REFUSED = { "X-Frame-Options": "SAMEORIGIN" };

const ADMIN_PAGES = [
  "/admin",
  "/admin/",
  "/admin/approvals/0f6c2a",
  "/admin/collections/posts/12",
  // The same pages spelled percent-encoded, which Next.js routes decoded.
  "/%61dmin/approvals/0f6c2a",
  "/admin%2Fapprovals%2F0f6c2a",
];

const SITE_PAGES = [
  "/",
  "/about",
  "/blog/admin",
  "/administrators",
  "/page-builder-canvas",
];

const API = ["/admin/api", "/admin/api/approvals"];

describe("the admin's pages against framing", () => {
  it("are sent X-Frame-Options SAMEORIGIN alone by default, from the rules every app's headers() returns", () => {
    for (const path of ADMIN_PAGES) {
      expect(sentFor(nextlyUploadHeaders(), path), path).toEqual(REFUSED);
    }
  });

  it("leave the site's own pages and the API handler's answers as they were", () => {
    // The API route sets its own stricter policy on what it answers.
    for (const path of [...SITE_PAGES, ...API]) {
      expect(sentFor(nextlyUploadHeaders(), path), path).toEqual({});
    }
  });

  it("are sent the same through withNextly, with the site's pages and the API untouched", async () => {
    const rules = await wrappedRules({});
    for (const path of ADMIN_PAGES) {
      expect(sentFor(rules, path), path).toEqual(REFUSED);
    }
    for (const path of [...SITE_PAGES, ...API]) {
      expect(sentFor(rules, path), path).toEqual({});
    }
  });

  it("leave a site's policy for one admin route in force there", async () => {
    const site: HeaderRule = {
      source: "/admin/approvals/:path*",
      headers: [
        {
          key: "Content-Security-Policy",
          value: "default-src 'self'; frame-ancestors 'none'",
        },
      ],
    };
    for (const adminFrameAncestors of [undefined, "'self'"]) {
      const rules = await wrappedRules(
        { headers: async () => [site] },
        { adminFrameAncestors }
      );
      expect(
        sentFor(rules, "/admin/approvals/0f6c2a")["Content-Security-Policy"],
        String(adminFrameAncestors)
      ).toBe("default-src 'self'; frame-ancestors 'none'");
    }
  });

  it("leave a site's conditional policy in force on the requests it matches", async () => {
    const site: HeaderRule = {
      source: "/admin/:path*",
      has: [{ type: "header", key: "x-embedded" }],
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      ],
    };
    const rules = await wrappedRules(
      { headers: async () => [site] },
      { adminFrameAncestors: "'self'" }
    );
    expect(
      sentFor(rules, "/admin/approvals/0f6c2a", { "x-embedded": "1" })[
        "Content-Security-Policy"
      ]
    ).toBe("frame-ancestors 'none'");
    // Without the condition, Nextly's own policy applies.
    expect(
      sentFor(rules, "/admin/approvals/0f6c2a")["Content-Security-Policy"]
    ).toBe("frame-ancestors 'self'");
  });

  it("leave a site's X-Frame-Options DENY in force, adding no policy of Nextly's", async () => {
    const site: HeaderRule = {
      source: "/:path*",
      headers: [{ key: "X-Frame-Options", value: "DENY" }],
    };
    const rules = await wrappedRules({ headers: async () => [site] });
    expect(sentFor(rules, "/admin/approvals/0f6c2a")).toEqual({
      "X-Frame-Options": "DENY",
    });
  });

  it("send the frame-ancestors policy adminFrameAncestors names, with X-Frame-Options only where it can say the same", async () => {
    expect(
      sentFor(nextlyUploadHeaders({ adminFrameAncestors: "'self'" }), "/admin")
    ).toEqual({
      "Content-Security-Policy": "frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
    });
    expect(
      sentFor(nextlyUploadHeaders({ adminFrameAncestors: "'none'" }), "/admin")
    ).toEqual({
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
    });
    const preview = "'self' https://preview.example.com";
    const expected = {
      "Content-Security-Policy": `frame-ancestors ${preview}`,
    };
    expect(
      sentFor(
        nextlyUploadHeaders({ adminFrameAncestors: preview }),
        "/admin/approvals/0f6c2a"
      )
    ).toEqual(expected);
    // A new project's config sends the default set itself; withNextly's
    // setting still decides.
    const rules = await wrappedRules(
      { headers: async () => nextlyUploadHeaders() },
      { adminFrameAncestors: preview }
    );
    expect(sentFor(rules, "/admin/approvals/0f6c2a")).toEqual(expected);
    for (const path of [...SITE_PAGES, ...API]) {
      expect(sentFor(rules, path), path).toEqual({});
    }
  });

  it("send nothing when adminFrameAncestors is false", async () => {
    const off = nextlyUploadHeaders({ adminFrameAncestors: false });
    expect(sentFor(off, "/admin/approvals/0f6c2a")).toEqual({});
    const rules = await wrappedRules({}, { adminFrameAncestors: false });
    expect(sentFor(rules, "/admin/approvals/0f6c2a")).toEqual({});
  });

  it("refuse an adminFrameAncestors that would add a directive or a policy", () => {
    for (const value of ["'self'; script-src *", "'self', *", "", "a\nb"]) {
      // A configuration error: its public message stays generic, and the
      // operator's log names the option.
      expect(() => nextlyUploadHeaders({ adminFrameAncestors: value })).toThrow(
        expect.objectContaining({
          code: "CONFIGURATION_ERROR",
          logMessage: expect.stringContaining("adminFrameAncestors"),
        })
      );
    }
  });

  it("is a rule Next.js accepts", () => {
    // Next.js refuses a config whose header source it cannot compile, at
    // start: checked with its own validator, which exits on a bad rule.
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`process.exit(${String(code)})`);
    });
    try {
      for (const adminFrameAncestors of [undefined, "'self'"]) {
        expect(() =>
          checkCustomRoutes(
            nextlyUploadHeaders({ adminFrameAncestors }),
            "header"
          )
        ).not.toThrow();
      }
    } finally {
      exit.mockRestore();
    }
  });
});

describe("the pages nobody may frame", () => {
  const ALONE = "/admin/alone/acme-connect/allow";
  const UNFRAMED = {
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
  };
  const policy = (source: string, value: string, has?: Condition[]) => ({
    source,
    headers: [{ key: "Content-Security-Policy", value }],
    ...(has === undefined ? {} : { has }),
  });

  it("are sent both refusals, however their address is spelled, whatever the admin's other pages allow", async () => {
    for (const adminFrameAncestors of [
      undefined,
      "'self' https://preview.example.com",
      false,
    ] as const) {
      const options = { adminFrameAncestors };
      for (const rules of [
        nextlyUploadHeaders(options),
        await wrappedRules({}, options),
      ]) {
        for (const path of [
          ALONE,
          "/admin/alone/acme-connect/a/b",
          "/%61dmin/%61lone/acme-connect/allow",
          "/admin%2Falone%2Facme-connect%2Fallow",
        ]) {
          expect(sentFor(rules, path), path).toEqual(UNFRAMED);
        }
      }
    }
  });

  it("are the pages under the kept address alone", () => {
    for (const path of [
      ...ADMIN_PAGES,
      "/admin/alone",
      "/admin/alones/acme-connect/allow",
      "/admin/plugins/alone/allow",
    ]) {
      expect(sentFor(nextlyUploadHeaders(), path), path).toEqual(REFUSED);
    }
    expect(sentFor(nextlyUploadHeaders(), "/alone/a/b")).toEqual({});
  });

  it.each([
    "/:path*",
    "/(.*)",
    "/((?!_next|favicon.ico).*)",
    "/admin/:path*",
    "/admin/:section(alone|settings)/:rest*",
    ALONE,
  ])(
    "keep a site's own policy whole, the refusal beside it, where its rule is %s",
    async source => {
      const site = "default-src 'self' https://cdn.example.com:443; img-src *";
      const rules = await wrappedRules({
        headers: async () => [policy(source, site)],
      });
      expect(sentFor(rules, ALONE)).toEqual({
        "Content-Security-Policy": `${site}, frame-ancestors 'none'`,
        "X-Frame-Options": "DENY",
      });
      // Every other page the rule matches is sent the site's policy as it is.
      if (source !== ALONE) {
        expect(
          sentFor(rules, "/admin/settings")["Content-Security-Policy"]
        ).toBe(site);
      }
    }
  );

  it("are refused beside a site's policy that lets its own pages frame the admin, and its X-Frame-Options", async () => {
    const rules = await wrappedRules({
      headers: async () => [
        {
          source: "/admin/:path*",
          headers: [
            { key: "content-security-policy", value: "frame-ancestors 'self'" },
            { key: "x-frame-options", value: "SAMEORIGIN" },
          ],
        },
      ],
    });
    // Two policies are both enforced, so the stricter one decides.
    expect(sentFor(rules, ALONE)).toMatchObject({
      "content-security-policy":
        "frame-ancestors 'self', frame-ancestors 'none'",
      "x-frame-options": "DENY",
    });
    expect(sentFor(rules, "/admin/settings")).toMatchObject({
      "content-security-policy": "frame-ancestors 'self'",
      "x-frame-options": "SAMEORIGIN",
    });
  });

  it("follow the site's own rules in order and by their conditions", async () => {
    const rules = await wrappedRules({
      headers: async () => [
        policy("/:path*", "default-src 'self'"),
        policy("/admin/:path*", "default-src 'none'", [
          { type: "header", key: "x-strict" },
        ]),
      ],
    });
    expect(sentFor(rules, ALONE)["Content-Security-Policy"]).toBe(
      "default-src 'self', frame-ancestors 'none'"
    );
    expect(
      sentFor(rules, ALONE, { "x-strict": "1" })["Content-Security-Policy"]
    ).toBe("default-src 'none', frame-ancestors 'none'");
  });

  /** Every place a source's first parameter may stand, and how it may repeat or be left out. */
  const SOURCES = [
    "/admin/alone/:plugin/:path*",
    "/admin/:path*",
    "/admin/:area(alone|settings)/:path*",
    "/:area/:path*",
    "/:area(admin|blog)/:path+",
    "/:path*",
    "/:path+",
    "/:path(.*)",
    "/:path((?!_next).*)",
    "/:locale?/admin/:path*",
    "/:locale(en|de)?/:path*",
    "/:locale?/:path*",
    "/{:area-}?admin/:path*",
    "/:area(admin|blog)/:rest(.*)",
  ];
  const VALUE =
    "frame-ancestors 'self'; report-uri /csp/:area/:plugin/:locale/:rest/:path*";
  const OTHERS = [
    "/",
    "/blog/a/b",
    "/de/blog/a",
    "/admin",
    "/admin/settings/x",
  ];

  it.each(SOURCES)(
    "keep all a site's policy says of the address, the refusal beside it, where its rule is %s",
    async source => {
      const site = policy(source, VALUE);
      const rules = await wrappedRules({ headers: async () => [site] });
      for (const path of [ALONE, "/admin/alone/acme/a/b/c"]) {
        const own = sentFor([site], path)["Content-Security-Policy"];
        expect(own, path).toContain("frame-ancestors 'self'");
        expect(sentFor(rules, path), path).toEqual({
          "Content-Security-Policy": `${own}, frame-ancestors 'none'`,
          "X-Frame-Options": "DENY",
        });
      }
      // Any other page is sent the site's policy as it is, or none.
      for (const path of OTHERS) {
        expect(sentFor(rules, path)["Content-Security-Policy"], path).toBe(
          sentFor([site], path)["Content-Security-Policy"]
        );
      }
    }
  );

  it("fill in the segments a site's policy names", async () => {
    const rules = await wrappedRules({
      headers: async () => [
        policy(
          "/:area/alone/:plugin/:path*",
          "img-src https://:plugin.test/:area/:path*"
        ),
      ],
    });
    expect(sentFor(rules, ALONE)["Content-Security-Policy"]).toBe(
      "img-src https://acme-connect.test/admin/allow, frame-ancestors 'none'"
    );
  });

  it("fill in what the site's policy names of a condition", async () => {
    const rules = await wrappedRules({
      headers: async () => [
        policy("/:path*", "connect-src https://:tenant.example.com", [
          { type: "header", key: "x-tenant", value: "(?<tenant>.*)" },
        ]),
      ],
    });
    expect(
      sentFor(rules, ALONE, { "x-tenant": "acme" })["Content-Security-Policy"]
    ).toBe("connect-src https://acme.example.com, frame-ancestors 'none'");
  });

  it("are not touched by a site's rule for other pages, which gets no copy", async () => {
    const about = policy("/about", "default-src 'self'");
    const admin = policy("/admin/settings/:tab*", "default-src 'none'");
    const rules = await wrappedRules({ headers: async () => [about, admin] });
    expect(sentFor(rules, ALONE)).toEqual(UNFRAMED);
    expect(sentFor(rules, "/about")).toEqual({
      "Content-Security-Policy": "default-src 'self'",
    });
  });

  it("have rules Next.js accepts, the narrowed ones included", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`process.exit(${String(code)})`);
    });
    try {
      const rules = await wrappedRules({
        headers: async () => [
          policy("/((?!_next).*)", "default-src 'self'"),
          policy("/admin/:path*", "default-src 'self'"),
          ...SOURCES.map(source => policy(source, VALUE)),
        ],
      });
      expect(rules.length).toBeGreaterThan(5);
      expect(() => checkCustomRoutes(rules, "header")).not.toThrow();
    } finally {
      exit.mockRestore();
    }
  });
});
