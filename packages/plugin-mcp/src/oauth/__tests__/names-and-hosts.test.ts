/**
 * The smaller pieces consent and the client ID rule are built from: an app's
 * name made safe to show, the site's own hostnames, the facts consent leads
 * with, and the shape of a client ID given to an app added by hand.
 */
import { describe, expect, it } from "vitest";

import { newByHandClientId, readClientId } from "../client-id";
import { consentFacts } from "../consent-facts";
import { cleanDisplayName } from "../display-name";
import type { KnownApp } from "../registry";
import { siteHostsOf } from "../site-hosts";

describe("an app's name", () => {
  it.each([
    ["Chat Helper", "Chat Helper"],
    ["  Grok   Build ", "Grok Build"],
    ["Line\nbreak\tand tab", "Line break and tab"],
    // A right-to-left override would make the rest read backwards.
    ["Safe\u202eppA", "SafeppA"],
    ["Zero\u200bwidth\u2060joined", "Zerowidthjoined"],
    ["Bell\u0007", "Bell"],
    ["Café 🤖", "Café 🤖"],
  ])("shows %j as %j", (raw, shown) => {
    expect(cleanDisplayName(raw, 100)).toBe(shown);
  });

  it("is refused when nothing is left, or when it is too long once cleaned", () => {
    expect(cleanDisplayName(" \u200b\u202e ", 100)).toBeNull();
    expect(cleanDisplayName("a".repeat(11), 10)).toBeNull();
    // Counted after cleaning, and by code points: ten emoji are ten.
    expect(cleanDisplayName(`${"🤖".repeat(10)}\u200b\u200b`, 10)).toBe(
      "🤖".repeat(10)
    );
  });
});

describe("this site's own hostnames", () => {
  it("are the origin's and the allowed hosts', lower-case, without ports or a trailing dot", () => {
    expect(
      siteHostsOf("https://CMS.Example.com:8443", [
        "Admin.Example.com.",
        "[::1]",
      ])
    ).toEqual(new Set(["cms.example.com", "admin.example.com", "[::1]"]));
  });

  it("are the allowed hosts alone when no origin is known", () => {
    expect(siteHostsOf(null, ["cms.example.com"])).toEqual(
      new Set(["cms.example.com"])
    );
    expect(siteHostsOf("not a url", [])).toEqual(new Set());
  });
});

describe("what consent leads with", () => {
  const documentApp: KnownApp = {
    id: "a-1",
    kind: "metadata-document",
    clientId: "https://chat.example/oauth/cli-client-metadata",
    name: "Chat CLI",
    host: "chat.example",
    redirectUris: [
      "https://chat.example/api/mcp/auth_callback",
      "http://localhost:5000/cb",
    ],
  };

  it("names the publisher and the return host, and says when they are the same", () => {
    expect(
      consentFacts(documentApp, "https://chat.example/api/mcp/auth_callback")
    ).toEqual({
      kind: "metadata-document",
      name: "Chat CLI",
      publishedBy: "chat.example",
      returnsTo: "chat.example",
      hostsDiffer: false,
      returnsOnlyHere: false,
    });
  });

  it("flags a return host that differs from the publisher", () => {
    expect(
      consentFacts(documentApp, "http://localhost:61000/cb")
    ).toMatchObject({
      publishedBy: "chat.example",
      returnsTo: "localhost:61000",
      hostsDiffer: true,
    });
  });

  it("builds nothing for an address the app may not return to", () => {
    expect(consentFacts(documentApp, "https://evil.example/cb")).toBeNull();
  });

  it("names no publisher for an app added by hand, and warns when it returns only here", () => {
    const byHand: KnownApp = {
      id: "a-2",
      kind: "by-hand",
      clientId: "nextly-app-0123456789abcdefABCDEF",
      name: "Gemini CLI",
      host: null,
      redirectUris: ["http://localhost:7777/oauth/callback"],
    };
    expect(
      consentFacts(byHand, "http://localhost:40000/oauth/callback")
    ).toEqual({
      kind: "by-hand",
      name: "Gemini CLI",
      publishedBy: null,
      returnsTo: "localhost:40000",
      hostsDiffer: false,
      returnsOnlyHere: true,
    });
  });
});

describe("a client ID given to an app added by hand", () => {
  it("is read back as one, and differs every time", () => {
    const ids = Array.from({ length: 200 }, () => newByHandClientId());
    for (const clientId of ids) {
      expect(clientId).toMatch(/^nextly-app-[0-9A-Za-z]{22}$/);
      expect(readClientId(clientId, new Set())).toEqual({
        kind: "by-hand",
        clientId,
      });
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});
