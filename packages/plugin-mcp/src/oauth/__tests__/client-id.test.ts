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
    "https://chat.example.com/oauth/cli-client-metadata",
    "https://assistant.example.com/oauth/agent/client.json",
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
    [`https://app.example.com/${"a".repeat(300)}`, "too-long"],
    ["https://app.example.com/client json", "characters"],
    ['https://app.example.com/"client"', "characters"],
    ["https://app.example.com/clïent.json", "characters"],
    // A backslash: a browser reads it as a slash, so this goes to
    // evil.example.com while a reader stopping at `@` sees app.example.com.
    ["https://evil.example.com\\@app.example.com/client.json", "characters"],
    ["https://app.example.com/client\u0000.json", "characters"],
    ["nextly-app-short", "unrecognised"],
    ["my-client", "unrecognised"],
    ["http://app.example.com/client.json", "not-https"],
    ["cursor://app.example.com/client.json", "not-https"],
    // A user name before the host: app.example.com is the user, evil.example.com the host.
    ["https://app.example.com@evil.example.com/client.json", "user-name"],
    ["https://user:pass@app.example.com/client.json", "user-name"],
    ["https://@app.example.com/client.json", "user-name"],
    ["https://app.example.com/client.json#top", "fragment"],
    ["https://app.example.com/client.json?v=1", "query"],
    ["https://app.example.com/a/../client.json", "dot-segment"],
    ["https://app.example.com/./client.json", "dot-segment"],
    ["https://app.example.com/a/%2e%2E/client.json", "dot-segment"],
    ["https://app.example.com/", "no-path"],
    ["https://app.example.com", "no-path"],
    ["https://127.0.0.1/client.json", "host"],
    ["https://0x7f.1/client.json", "host"],
    ["https://[::1]/client.json", "host"],
    ["https://localhost/client.json", "host"],
    ["https://intranet/client.json", "host"],
    ["https://app.localhost/client.json", "special-use-name"],
    ["https://app.example.com./client.json", "host"],
    // Names kept for local networks or testing, one per family.
    ["https://printer.local/client.json", "special-use-name"],
    ["https://metadata.google.internal/client.json", "special-use-name"],
    ["https://router.home.arpa/client.json", "special-use-name"],
    ["https://1.0.0.127.in-addr.arpa/client.json", "special-use-name"],
    ["https://wiki.corp/client.json", "special-use-name"],
    ["https://nas.lan/client.json", "special-use-name"],
    ["https://portal.intranet/client.json", "special-use-name"],
    ["https://box.localdomain/client.json", "special-use-name"],
    ["https://app.test/client.json", "special-use-name"],
    ["https://app.example/client.json", "special-use-name"],
    ["https://app.invalid/client.json", "special-use-name"],
    ["https://hidden.onion/client.json", "special-use-name"],
    ["https://name.alt/client.json", "special-use-name"],
    // A host whose registered domain can't be worked out.
    ["https://login.example.org.x-.example.net/client.json", "no-domain"],
    ["https://login..example.net/client.json", "no-domain"],
    ["https://login.example.org.a+b.example.net/client.json", "no-domain"],
    ["https://App.example.com/client.json", "not-as-written"],
    ["https://app.example.com:443/client.json", "not-as-written"],
    // Any port but https's own: the site fetches a document from 443 only.
    ["https://app.example.com:8443/client.json", "port"],
    ["https://app.example.com:8080/client.json", "port"],
    ["https://app.example.com/a{b}", "not-as-written"],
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
