/**
 * The admin's pages refuse to be framed by another site: every admin page
 * (the approvals page among them) carries `Content-Security-Policy:
 * frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, through the
 * header rules every Nextly app's `next.config` sends (`nextlyUploadHeaders`,
 * which `withNextly` adds). Read through Next.js's own matcher, so a rule
 * counts as applying exactly where Next.js would apply it, and the site's
 * own pages are checked to carry nothing new.
 */
import { checkCustomRoutes } from "next/dist/lib/load-custom-routes.js";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nextlyUploadHeaders, withNextly } from "../next";

type HeaderRule = {
  source: string;
  headers: { key: string; value: string }[];
};

/** The headers Next.js sends for `path` under `rules`: every match, later rules winning. */
function sentFor(rules: HeaderRule[], path: string): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const rule of rules) {
    if (getPathMatch(rule.source)(path) === false) continue;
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

const REFUSED = {
  "Content-Security-Policy": "frame-ancestors 'self'",
  "X-Frame-Options": "SAMEORIGIN",
};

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

describe("the admin's pages against framing", () => {
  it("are sent frame-ancestors 'self' and SAMEORIGIN by the rules every app's headers() returns", () => {
    for (const path of ADMIN_PAGES) {
      expect(sentFor(nextlyUploadHeaders(), path), path).toEqual(REFUSED);
    }
  });

  it("leave the site's own pages and the API handler's answers as they were", () => {
    // The API route sets its own stricter policy on what it answers.
    for (const path of [...SITE_PAGES, "/admin/api", "/admin/api/approvals"]) {
      expect(sentFor(nextlyUploadHeaders(), path), path).toEqual({});
    }
  });

  it("are sent the same through withNextly, with the site's pages untouched", async () => {
    const rules = await wrappedRules({});
    for (const path of ADMIN_PAGES) {
      expect(sentFor(rules, path), path).toEqual(REFUSED);
    }
    for (const path of SITE_PAGES) {
      expect(sentFor(rules, path), path).toEqual({});
    }
  });

  it("fold frame-ancestors into a policy the site already sends, as one header", async () => {
    const site: HeaderRule = {
      source: "/:path*",
      headers: [
        {
          key: "Content-Security-Policy",
          value: "default-src 'self'; img-src *;",
        },
      ],
    };
    const rules = await wrappedRules({ headers: async () => [site] });
    expect(sentFor(rules, "/admin/approvals/0f6c2a")).toEqual({
      "Content-Security-Policy":
        "default-src 'self'; img-src *; frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
    });
    expect(sentFor(rules, "/about")).toEqual({
      "Content-Security-Policy": "default-src 'self'; img-src *;",
    });
  });

  it("leave a site's own frame-ancestors and X-Frame-Options to decide", async () => {
    const site: HeaderRule = {
      source: "/admin/:path*",
      headers: [
        {
          key: "content-security-policy",
          value: "frame-ancestors https://cms.example.com",
        },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    };
    const rules = await wrappedRules({ headers: async () => [site] });
    expect(sentFor(rules, "/admin/approvals/0f6c2a")).toEqual({
      "content-security-policy": "frame-ancestors https://cms.example.com",
      "X-Frame-Options": "DENY",
    });
  });

  it("follow adminFrameAncestors, sending no X-Frame-Options it cannot say", async () => {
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
    expect(
      sentFor(nextlyUploadHeaders({ adminFrameAncestors: "'none'" }), "/admin")
    ).toEqual({
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
    });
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
      expect(() =>
        checkCustomRoutes(nextlyUploadHeaders(), "header")
      ).not.toThrow();
    } finally {
      exit.mockRestore();
    }
  });
});
