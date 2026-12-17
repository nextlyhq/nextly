/**
 * The policy an SVG is served under, directive by directive, since each one
 * closes a different door: a missing `sandbox` leaves a policy bypass on the
 * site's own origin, a missing `default-src 'none'` lets the file load from
 * anywhere, and a missing `style-src 'unsafe-inline'` would stop an ordinary
 * SVG drawing its own styling.
 */
import { describe, expect, it } from "vitest";

import {
  getSvgSecurityHeaders,
  isSvgMimeType,
  SVG_CSP_HEADER,
} from "../svg-security";

/** The policy's directives, by name. */
function directives(policy: string): Map<string, string> {
  return new Map(
    policy
      .split(";")
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => {
        const [name = "", ...values] = part.split(/\s+/);
        return [name, values.join(" ")] as const;
      })
  );
}

describe("the SVG policy", () => {
  it("refuses every load, allows the file's own inline styling and embedded images, and sandboxes it", () => {
    expect(directives(SVG_CSP_HEADER)).toEqual(
      new Map([
        ["default-src", "'none'"],
        ["img-src", "data:"],
        ["style-src", "'unsafe-inline'"],
        ["sandbox", ""],
      ])
    );
  });

  it("names no source a script could come from", () => {
    // `default-src 'none'` covers scripts only while no script directive
    // widens it again.
    for (const name of directives(SVG_CSP_HEADER).keys()) {
      expect(name).not.toMatch(/^script-src/);
    }
    expect(SVG_CSP_HEADER).not.toContain("unsafe-eval");
  });

  it("is sent with nosniff, so a browser never takes the file for another type", () => {
    expect(getSvgSecurityHeaders()).toEqual({
      "Content-Security-Policy": SVG_CSP_HEADER,
      "X-Content-Type-Options": "nosniff",
    });
  });

  it("recognises the SVG type however it is spelled", () => {
    expect(isSvgMimeType("image/svg+xml")).toBe(true);
    expect(isSvgMimeType(" Image/SVG+XML ")).toBe(true);
    expect(isSvgMimeType("image/png")).toBe(false);
  });
});
