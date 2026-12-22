/**
 * The admin's pages refuse to be framed by another site: every admin page
 * (the approvals page among them) carries `X-Frame-Options: SAMEORIGIN`,
 * through the header rules every Nextly app's `next.config` sends
 * (`nextlyUploadHeaders`, which `withNextly` adds), and a
 * `frame-ancestors` policy only where the site sets `adminFrameAncestors`.
 * The rule comes first, so the site's own rules for either header override
 * it. Read through Next.js's own matcher and condition check, so a rule
 * counts as applying exactly where Next.js would apply it; the site's own
 * pages and the API handler are checked to carry nothing new.
 */
import { checkCustomRoutes } from "next/dist/lib/load-custom-routes.js";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match.js";
import { matchHas } from "next/dist/shared/lib/router/utils/prepare-destination.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nextlyUploadHeaders, withNextly } from "../next";

type Condition = { type: "header"; key: string; value?: string };
type HeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
  has?: Condition[];
  missing?: Condition[];
};

/**
 * The headers Next.js sends for `path` under `rules`, for a request carrying
 * `requestHeaders`: every matching rule, later rules winning, as the
 * Next.js `headers()` docs say.
 */
function sentFor(
  rules: HeaderRule[],
  path: string,
  requestHeaders: Record<string, string> = {}
): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const rule of rules) {
    if (getPathMatch(rule.source)(path) === false) continue;
    // Next.js's own check of `has` and `missing`, which reads only the
    // request's headers for header conditions.
    const request = { headers: requestHeaders };
    if (matchHas(request, {}, rule.has, rule.missing) === false) continue;
    for (const header of rule.headers) sent[header.key] = header.value;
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
