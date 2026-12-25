/**
 * The return address rules and the matcher: exact, except that two http
 * addresses on the same loopback host may differ in port.
 */
import { describe, expect, it } from "vitest";

import {
  readRedirectUri,
  redirectMatches,
  REDIRECT_URI_REFUSALS,
} from "../redirect-uri";

describe("a return address", () => {
  it.each([
    ["https://chat.example/api/mcp/auth_callback", false],
    ["https://assistant.example/connector_oauth_redirect", false],
    ["https://app.example/cb?app=1", false],
    ["http://127.0.0.1:33418/", true],
    ["http://localhost:8787/callback", true],
    ["http://[::1]:5000/cb", true],
    // https to this computer is plain https: the port rule is http's alone.
    ["https://localhost:3000/cb", false],
    // An IP address, and a name that is itself a public suffix, are their own
    // registered domain.
    ["https://127.0.0.1/cb", false],
    ["https://github.io/cb", false],
    // A final dot on https leaves the address plain https.
    ["https://app.localhost./cb", false],
  ])("accepts %s (on this computer: %s)", (uri, loopback) => {
    const read = readRedirectUri(uri);
    expect(read).toMatchObject({ ok: true, uri, loopback });
  });

  it.each([
    ["", "missing"],
    [`https://app.example/${"a".repeat(300)}`, "too-long"],
    ["https://app.example/a b", "characters"],
    ["https://evil.example\\@app.example/cb", "characters"],
    ["not an address", "characters"],
    ["notanaddress", "unparseable"],
    // App links: the browser hands these to whichever program claims them.
    ["cursor://anysphere.cursor-retrieval/callback", "app-link"],
    ["vscode://vscode.github-authentication/did-authenticate", "app-link"],
    ["com.example.app:/oauth2redirect", "app-link"],
    ["javascript:alert(1)", "app-link"],
    ["http://app.example/cb", "insecure"],
    ["http://127.0.0.2/cb", "insecure"],
    ["http://localhost.evil.example/cb", "insecure"],
    // http to this computer is the three names exactly, with no final dot.
    ["http://localhost./cb", "insecure"],
    ["https://app.example@evil.example/cb", "user-name"],
    ["http://user@127.0.0.1:5000/cb", "user-name"],
    ["https://app.example/cb#done", "fragment"],
    ["https://APP.example/cb", "not-as-written"],
    ["http://127.0.0.1:80/cb", "not-as-written"],
    ["https://app.example/a/../cb", "not-as-written"],
    // A host whose registered domain can't be worked out: an empty part, a
    // part ending or starting in a hyphen, a character a domain name can't
    // hold.
    ["https://login.example.org.x-.example.net/cb", "no-domain"],
    ["https://login..example.net/cb", "no-domain"],
    ["https://login.example.org.a+b.example.net/cb", "no-domain"],
    ["https://-start.example.net/cb", "no-domain"],
  ])("refuses %j: %s", (uri, reason) => {
    expect(readRedirectUri(uri)).toEqual({ ok: false, reason });
  });

  it("explains an app link plainly, naming what is accepted instead", () => {
    expect(REDIRECT_URI_REFUSALS["app-link"]).toContain("cursor://");
    expect(REDIRECT_URI_REFUSALS["app-link"]).toContain("https");
  });
});

describe("matching a requested return address", () => {
  const listed = [
    "https://chat.example/api/mcp/auth_callback",
    "http://127.0.0.1:33418/",
    "http://localhost:8787/callback",
    "http://[::1]:7000/cb?x=1",
  ];

  it("matches an address listed exactly", () => {
    expect(redirectMatches(listed, listed[0] ?? "")).toBe(true);
  });

  it.each([
    "https://chat.example/api/mcp/auth_callbacks",
    "https://chat.example/api/mcp/auth_callbac",
    "https://chat.example/api/mcp/auth_callback/",
    "https://chat.example/api/mcp/auth_callback?x=1",
    "https://chat.example:8443/api/mcp/auth_callback",
  ])("refuses %s, one character or part off", requested => {
    expect(redirectMatches(listed, requested)).toBe(false);
  });

  it.each([
    "http://127.0.0.1:51234/",
    "http://127.0.0.1/",
    "http://localhost:3000/callback",
    "http://[::1]:9/cb?x=1",
  ])("matches %s on any port of the same loopback host", requested => {
    expect(redirectMatches(listed, requested)).toBe(true);
  });

  it.each([
    // The port rule never crosses hosts, paths, queries or the trailing slash.
    ["http://localhost:33418/", "another loopback host"],
    ["http://127.0.0.1:51234", "no trailing slash"],
    ["http://127.0.0.1:51234/x", "another path"],
    ["http://localhost:3000/callback?y=2", "a query added"],
    ["http://[::1]:9/cb", "the query dropped"],
    ["http://localhost:3000/callback?", "an empty query added"],
    ["https://127.0.0.1:33418/", "https in place of http"],
  ])("refuses %s: %s", requested => {
    expect(redirectMatches(listed, requested)).toBe(false);
  });

  it("never gives the port rule to a host that is not this computer", () => {
    const remote = ["https://app.example:8443/cb"];
    expect(redirectMatches(remote, "https://app.example:8443/cb")).toBe(true);
    expect(redirectMatches(remote, "https://app.example:9443/cb")).toBe(false);
  });

  it("refuses a requested address the rules refuse, even when it is listed", () => {
    // A list holding an address the rules refuse, which nothing here writes,
    // still lets nobody return there.
    expect(redirectMatches(["cursor://app/cb"], "cursor://app/cb")).toBe(false);
  });
});
