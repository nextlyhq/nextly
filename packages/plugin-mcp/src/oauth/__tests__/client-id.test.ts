/**
 * The client ID rules, as a table: each refused shape names the rule that
 * refused it, and the accepted shapes sit beside them, so a rule that began
 * refusing everything would fail the acceptances rather than pass the
 * refusals.
 */
import { describe, expect, it } from "vitest";

import { CLIENT_ID_REFUSALS, readClientId } from "../client-id";

/** This site's own hostnames, as `site-hosts.ts` builds them. */
const SITE = new Set(["cms.example.com", "media.example.net"]);

describe("a client ID", () => {
  it.each([
    "https://chat.example/oauth/cli-client-metadata",
    "https://assistant.example/oauth/agent/client.json",
    "https://app.example:8443/client.json",
    "https://xn--exmple-cua.com/client.json",
    // A host that merely ends in the site's letters is not under it.
    "https://notcms.example.com/client.json",
  ])("accepts %s as a document address, reporting its host", clientId => {
    const read = readClientId(clientId, SITE);
    expect(read).toEqual({
      kind: "metadata-document",
      clientId,
      host: new URL(clientId).hostname,
    });
  });

  it("accepts the shape this site gives an app added by hand", () => {
    const clientId = "nextly-app-0123456789abcdefABCDEF";
    expect(readClientId(clientId, SITE)).toEqual({ kind: "by-hand", clientId });
  });

  it.each([
    ["", "missing"],
    [`https://app.example/${"a".repeat(300)}`, "too-long"],
    ["https://app.example/client json", "characters"],
    ['https://app.example/"client"', "characters"],
    ["https://app.example/clïent.json", "characters"],
    // A backslash: a browser reads it as a slash, so this goes to
    // evil.example while a reader stopping at `@` sees app.example.
    ["https://evil.example\\@app.example/client.json", "characters"],
    ["https://app.example/client\u0000.json", "characters"],
    ["nextly-app-short", "unrecognised"],
    ["my-client", "unrecognised"],
    ["http://app.example/client.json", "not-https"],
    ["cursor://app.example/client.json", "not-https"],
    // A user name before the host: app.example is the user, evil.example the host.
    ["https://app.example@evil.example/client.json", "user-name"],
    ["https://user:pass@app.example/client.json", "user-name"],
    ["https://@app.example/client.json", "user-name"],
    ["https://app.example/client.json#top", "fragment"],
    ["https://app.example/client.json?v=1", "query"],
    ["https://app.example/a/../client.json", "dot-segment"],
    ["https://app.example/./client.json", "dot-segment"],
    ["https://app.example/a/%2e%2E/client.json", "dot-segment"],
    ["https://app.example/", "no-path"],
    ["https://app.example", "no-path"],
    ["https://127.0.0.1/client.json", "host"],
    ["https://0x7f.1/client.json", "host"],
    ["https://[::1]/client.json", "host"],
    ["https://localhost/client.json", "host"],
    ["https://intranet/client.json", "host"],
    ["https://app.localhost/client.json", "host"],
    ["https://app.example./client.json", "host"],
    ["https://App.example/client.json", "not-as-written"],
    ["https://app.example:443/client.json", "not-as-written"],
    ["https://app.example/a{b}", "not-as-written"],
    ["https://cms.example.com/uploads/client.json", "this-site"],
    ["https://cdn.cms.example.com/client.json", "this-site"],
    ["https://media.example.net/files/client.json", "this-site"],
  ])("refuses %j: %s", (clientId, reason) => {
    expect(readClientId(clientId, SITE)).toEqual({ kind: "refused", reason });
  });

  it("is refused on this site's own host only when that host is one of the site's", () => {
    // The control for the site rule: the same address with no site hosts
    // passes, so the refusal above is the site rule's and no other.
    const uploaded = "https://cms.example.com/uploads/client.json";
    expect(readClientId(uploaded, new Set()).kind).toBe("metadata-document");
  });

  it("has words for every refusal, none repeating the client ID", () => {
    for (const message of Object.values(CLIENT_ID_REFUSALS)) {
      expect(message).toMatch(/\.$/);
      expect(message).not.toContain("https://");
    }
  });
});
