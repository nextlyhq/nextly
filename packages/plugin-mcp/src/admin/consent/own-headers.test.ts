/**
 * When the consent page may offer "Allow": each way a site can send its
 * headers, judged as a browser follows them.
 */
import { describe, expect, it } from "vitest";

import { mayOfferAllow } from "./own-headers";

const CSP = "Content-Security-Policy";
const XFO = "X-Frame-Options";
const NONE = "frame-ancestors 'none'";
const OWN = "default-src 'self'; script-src 'self' https://cdn.example.net";
const FOREIGN = "frame-ancestors 'self' https://portal.example.org";

/** The page's own address answered with `headers`, one entry per header sent. */
const answered = (...headers: [string, string][]) => ({
  ok: true,
  redirected: false,
  headers: new Headers(headers),
});

describe("the consent page offers Allow", () => {
  it.each([
    ["Nextly's own headers", [CSP, NONE], [XFO, "DENY"]],
    [
      "Nextly's own beside the site's policy, in one header",
      [CSP, `${OWN}, ${NONE}`],
      [XFO, "DENY"],
    ],
    [
      "the site's own, for itself alone",
      [CSP, `${OWN}; frame-ancestors 'self'`],
    ],
    ["two policies, one of them strict", [CSP, FOREIGN], [CSP, NONE]],
    ["the same two in one header", [CSP, `${FOREIGN}, ${NONE}`]],
    [
      "a policy that says nothing of frames, beside DENY",
      [CSP, OWN],
      [XFO, "DENY"],
    ],
    ["SAMEORIGIN alone", [XFO, "SAMEORIGIN"]],
    ["other letter case and spacing", [CSP, " FRAME-ANCESTORS   'SELF' ;"]],
    ["lower case", [XFO, " deny "]],
  ] as [string, ...[string, string][]][])("with %s", (_what, ...headers) => {
    expect(mayOfferAllow(answered(...headers), false)).toBe(true);
  });

  it.each([
    ["no headers at all"],
    ["another site allowed", [CSP, FOREIGN]],
    // A browser that reads the policy doesn't look at the other header.
    ["another site allowed, beside DENY", [CSP, FOREIGN], [XFO, "DENY"]],
    ["a policy that is only reported", [`${CSP}-Report-Only`, NONE]],
    [
      "two policies in one header, both letting another site in",
      [CSP, `${FOREIGN}, frame-ancestors https:`],
    ],
    ["a policy that says nothing of frames", [CSP, OWN]],
    ["no source named", [CSP, "frame-ancestors"]],
    ["'none' beside a site, which cancels it", [CSP, `${NONE} https:`]],
    [
      "a strict one after the one that counts",
      [CSP, `frame-ancestors https:; ${NONE}`],
    ],
    ["the word only in another directive", [CSP, `report-uri /x?${NONE}`]],
    ["a list", [XFO, "DENY, SAMEORIGIN"]],
    ["ALLOW-FROM", [XFO, "ALLOW-FROM https://portal.example.org"]],
    ["an unknown value", [XFO, "NEVER"]],
  ] as [string, ...[string, string][]][])(
    "not with %s",
    (_what, ...headers) => {
      expect(mayOfferAllow(answered(...headers), false)).toBe(false);
    }
  );

  it("not when its own address can't be asked, or answers from another", () => {
    const strict = answered([CSP, NONE], [XFO, "DENY"]);
    expect(mayOfferAllow(strict, false)).toBe(true);
    expect(mayOfferAllow(null, false)).toBe(false);
    expect(mayOfferAllow({ ...strict, ok: false }, false)).toBe(false);
    expect(mayOfferAllow({ ...strict, redirected: true }, false)).toBe(false);
  });

  it("not inside a frame, whatever the headers", () => {
    const strict = answered([CSP, NONE], [XFO, "DENY"]);
    expect(mayOfferAllow(strict, true)).toBe(false);
  });
});
