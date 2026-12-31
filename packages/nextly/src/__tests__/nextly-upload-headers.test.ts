/**
 * The headers a Next.js app sends for local uploads it serves as static
 * files from `public/` (`nextlyUploadHeaders`), read through Next.js's own
 * matcher so a rule counts as applying exactly where Next.js would apply it:
 * `nosniff` on every upload, and an SVG's policy on SVGs alone. A PDF or an
 * image gets no sandbox, which would stop a browser's viewer showing it.
 */
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match.js";
import { checkCustomRoutes } from "next/dist/lib/load-custom-routes.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nextlyUploadHeaders, withNextly } from "../next";
import { SVG_CSP_HEADER } from "../storage/svg-security";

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

describe("nextlyUploadHeaders", () => {
  it("sends an SVG's policy and nosniff for an SVG under /uploads, at any depth and in any case", () => {
    for (const path of [
      "/uploads/2026/12/b29a5c8b-arrow.svg",
      "/uploads/icon.SVG",
    ]) {
      expect(sentFor(nextlyUploadHeaders(), path)).toEqual({
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": SVG_CSP_HEADER,
      });
    }
  });

  it("sends nosniff alone for every other upload", () => {
    for (const path of [
      "/uploads/2026/12/photo.png",
      "/uploads/sheet.pdf",
      "/uploads/svg/photo.jpg",
      "/uploads/2026/12/arrow.svg.png",
    ]) {
      expect(sentFor(nextlyUploadHeaders(), path)).toEqual({
        "X-Content-Type-Options": "nosniff",
      });
    }
  });

  it("sends nothing outside the uploads folder", () => {
    for (const path of ["/logo.svg", "/uploadsx/a.svg", "/blog/uploads"]) {
      expect(sentFor(nextlyUploadHeaders(), path)).toEqual({});
    }
  });

  it("sends the same for an address that spells the folder or the extension percent-encoded", () => {
    // Next.js matches header rules against the address as sent, but finds
    // the static file by its decoded form, so `icon.%73vg` is `icon.svg`.
    for (const path of [
      "/uploads/icon.%73vg",
      "/uploads/icon%2esvg",
      "/uploads/icon%2Esvg",
      "/uploads/icon.%53%56%47",
      "/uploads/icon.s%76%67",
      "/%75ploads/2026/12/icon.svg",
      "/upload%73/icon.svg",
      "/uploads%2Ficon.svg",
      "/uploads%2f2026%2F12%2ficon.svg",
    ]) {
      expect(sentFor(nextlyUploadHeaders(), path)).toEqual({
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": SVG_CSP_HEADER,
      });
    }
    expect(sentFor(nextlyUploadHeaders(), "/%75ploads/sheet.%70df")).toEqual({
      "X-Content-Type-Options": "nosniff",
    });
  });

  it("is a set of rules Next.js accepts", () => {
    // Next.js refuses a config whose header source it cannot compile, at
    // start: checked with its own validator, which exits on a bad rule.
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`process.exit(${String(code)})`);
    });
    try {
      for (const publicPath of [
        undefined,
        "/media",
        "/files/uploads",
        "/site-media",
      ]) {
        expect(() =>
          checkCustomRoutes(nextlyUploadHeaders({ publicPath }), "header")
        ).not.toThrow();
      }
    } finally {
      exit.mockRestore();
    }
  });

  it("follows a local storage folder served at another address", () => {
    const rules = nextlyUploadHeaders({ publicPath: "/media/" });
    expect(sentFor(rules, "/media/a.svg")["Content-Security-Policy"]).toBe(
      SVG_CSP_HEADER
    );
    expect(sentFor(rules, "/uploads/a.svg")).toEqual({});

    const nested = nextlyUploadHeaders({ publicPath: "/site-media/files" });
    expect(
      sentFor(nested, "/site-media/files/a.svg")["Content-Security-Policy"]
    ).toBe(SVG_CSP_HEADER);
    expect(sentFor(nested, "/site-media/a.svg")).toEqual({});
  });
});

describe("withNextly", () => {
  it("adds the upload headers to a config with none of its own", async () => {
    const config = withNextly({}) as { headers?: () => Promise<HeaderRule[]> };
    const rules = (await config.headers?.()) ?? [];
    expect(sentFor(rules, "/uploads/a.svg")["Content-Security-Policy"]).toBe(
      SVG_CSP_HEADER
    );
  });

  it("adds no second copy of the upload rules to a config that sends them already", async () => {
    // A new project's config returns nextlyUploadHeaders() from its own
    // headers(), and adding the SEO plugin wraps that config in withNextly.
    const config = withNextly({
      headers: async () => nextlyUploadHeaders(),
    }) as { headers: () => Promise<HeaderRule[]> };
    expect(await config.headers()).toEqual(nextlyUploadHeaders());
  });

  it("keeps the upload policy last when the config sends the upload rules before a site-wide one", async () => {
    // A new project's config returns nextlyUploadHeaders() and a site adds
    // its own policy after them: Next.js applies the last matching rule for
    // a header, so the SVG policy must still come after the site's.
    const site: HeaderRule = {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "default-src 'self'" },
      ],
    };
    const config = withNextly({
      headers: async () => [...nextlyUploadHeaders(), site],
    }) as { headers: () => Promise<HeaderRule[]> };
    const rules = await config.headers();
    // The two upload rules last, after the site's. The admin's framing rules
    // are admin-frame-headers.test.ts's.
    const uploads = nextlyUploadHeaders().slice(-2);
    expect(sentFor(uploads, "/uploads/a.svg")).not.toEqual({});
    expect(rules.slice(-2)).toEqual(uploads);
    expect(rules).toContainEqual(site);
    expect(sentFor(rules, "/uploads/a.svg")["Content-Security-Policy"]).toBe(
      SVG_CSP_HEADER
    );
  });

  it("keeps the app's own header rules, with the upload policy after them", async () => {
    const theirs: HeaderRule = {
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Content-Security-Policy", value: "default-src 'self'" },
      ],
    };
    const config = withNextly({ headers: async () => [theirs] }) as {
      headers: () => Promise<HeaderRule[]>;
    };
    const rules = await config.headers();
    // Behind only the admin's two framing rules, which lead so the site's
    // own rules override them.
    expect(rules[2]).toEqual(theirs);
    // The site's own policy for its pages stays; an SVG upload gets the
    // stricter one, whatever a site-wide rule says.
    expect(sentFor(rules, "/about")).toEqual({
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'",
    });
    expect(sentFor(rules, "/uploads/a.svg")["Content-Security-Policy"]).toBe(
      SVG_CSP_HEADER
    );
  });
});
