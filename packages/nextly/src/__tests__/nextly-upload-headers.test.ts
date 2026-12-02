/**
 * The headers a Next.js app sends for local uploads it serves as static
 * files from `public/` (`nextlyUploadHeaders`), read through Next.js's own
 * matcher so a rule counts as applying exactly where Next.js would apply it:
 * `nosniff` on every upload, and an SVG's policy on SVGs alone. A PDF or an
 * image gets no sandbox, which would stop a browser's viewer showing it.
 */
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match.js";
import { afterEach, describe, expect, it } from "vitest";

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

  it("follows a local storage folder served at another address", () => {
    const rules = nextlyUploadHeaders({ publicPath: "/media/" });
    expect(sentFor(rules, "/media/a.svg")["Content-Security-Policy"]).toBe(
      SVG_CSP_HEADER
    );
    expect(sentFor(rules, "/uploads/a.svg")).toEqual({});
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
    expect(rules[0]).toEqual(theirs);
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
