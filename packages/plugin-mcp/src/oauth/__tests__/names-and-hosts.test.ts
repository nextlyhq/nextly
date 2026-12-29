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
    // Put in composed form: a decomposed accent is one letter, not two.
    ["Cafe\u0301", "Caf\u00e9"],
    // Scripts that stack marks keep them: Hindi, Burmese ("school",
    // "because", and "reduce" with five marks on one letter) and Tibetan.
    ["नमस्ते", "नमस्ते"],
    ["ကျောင်း", "ကျောင်း"],
    ["ကြောင်း", "ကြောင်း"],
    ["လျှော့", "လျှော့"],
    ["བསྒྲུབས", "བསྒྲུབས"],
    // A tower of marks keeps six of them.
    [
      "Z\u0334\u0322\u031b\u0316\u034d\u0347\u0353\u0354ap",
      "Z\u0334\u0322\u031b\u0316\u034d\u0347ap",
    ],
    // A variation selector or another invisible character after a letter
    // goes, and what is left is put in composed form again.
    ["Café\uFE0F", "Café"],
    ["Cafe\u200b\u0301", "Caf\u00e9"],
    ["Real\u180BApp", "RealApp"],
    ["Real\u2065\uFFF0App", "RealApp"],
    // A whole emoji keeps what it needs to look as meant: its variation
    // selector, its joiners, its keycap or its tag characters.
    ["❤️ Notes", "❤️ Notes"],
    ["👩🏽‍💻 Dev", "👩🏽‍💻 Dev"],
    ["🏳️‍🌈 Pride", "🏳️‍🌈 Pride"],
    ["1️⃣ First", "1️⃣ First"],
    ["🏴󠁧󠁢󠁳󠁣󠁴󠁿 Scot", "🏴󠁧󠁢󠁳󠁣󠁴󠁿 Scot"],
    // Fillers that draw nothing.
    ["Real\u3164App", "RealApp"],
    ["Real\u115F\u1160App", "RealApp"],
    ["Real\u2800App", "RealApp"],
    ["Real\uFFA0App", "RealApp"],
    // Marks that draw nothing: the combining grapheme joiner and Khmer's
    // inherent vowels.
    ["Real\u034FApp", "RealApp"],
    ["Real\u17B4\u17B5App", "RealApp"],
  ])("shows %j as %j", (raw, shown) => {
    expect(cleanDisplayName(raw, 100)).toBe(shown);
  });

  it("is refused when nothing is left, or when it is too long once cleaned", () => {
    expect(cleanDisplayName(" \u200b\u202e ", 100)).toBeNull();
    // A name made only of fillers looks blank, and is.
    expect(cleanDisplayName("\u3164\u2800\u115F", 100)).toBeNull();
    // So is one made only of characters that draw nothing, or only of marks
    // or punctuation, with no letter, number or symbol.
    for (const blank of [
      "\uFE0F",
      "\u{E0100}",
      "\u180B",
      "\u2065",
      "\uFFF0",
      "\u{E0080}",
      "\u0301\u0301",
      "...",
    ]) {
      expect(cleanDisplayName(blank, 100), JSON.stringify(blank)).toBeNull();
    }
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
    clientId: "https://login.chat.example.co.uk/oauth/cli-client-metadata",
    name: "Chat CLI",
    host: "login.chat.example.co.uk",
    redirectUris: [
      "https://app.chat.example.co.uk/api/mcp/auth_callback",
      "https://chat-helper.vercel.app/callback",
      "http://localhost:5000/cb",
    ],
    detailsHash: "a".repeat(64),
  };

  it("leads with each place's registrable domain, then its full host", () => {
    expect(
      consentFacts(
        documentApp,
        "https://app.chat.example.co.uk/api/mcp/auth_callback"
      )
    ).toEqual({
      kind: "metadata-document",
      name: "Chat CLI",
      publishedBy: {
        domain: "example.co.uk",
        host: "login.chat.example.co.uk",
      },
      returnsTo: { domain: "example.co.uk", host: "app.chat.example.co.uk" },
      // Two hosts of one owner.
      hostsDiffer: true,
      domainsDiffer: false,
      returnsToThisComputer: false,
    });
  });

  it("says a return to the host its details are on, on any port, is the same", () => {
    const port = "https://login.chat.example.co.uk:8443/cb";
    expect(
      consentFacts({ ...documentApp, redirectUris: [port] }, port)
    ).toMatchObject({ hostsDiffer: false, domainsDiffer: false });
  });

  it("counts a shared hosting suffix as many domains, and flags one that differs", () => {
    // vercel.app is a suffix anyone registers under, so the domain is the
    // app's own name on it, not vercel.app.
    expect(
      consentFacts(documentApp, "https://chat-helper.vercel.app/callback")
    ).toMatchObject({
      returnsTo: {
        domain: "chat-helper.vercel.app",
        host: "chat-helper.vercel.app",
      },
      hostsDiffer: true,
      domainsDiffer: true,
    });
  });

  it("flags a return to this computer, keeping its port", () => {
    expect(
      consentFacts(documentApp, "http://localhost:61000/cb")
    ).toMatchObject({
      returnsTo: { domain: "localhost", host: "localhost:61000" },
      domainsDiffer: true,
      returnsToThisComputer: true,
    });
  });

  it.each([
    "https://localhost:3000/cb",
    "https://app.localhost/cb",
    "https://127.0.0.1/cb",
    "https://127.0.0.2:8443/cb",
    "https://[::1]/cb",
    "https://[::ffff:7f00:1]/cb",
    // A final dot names the same host, and the any-address forms reach this
    // computer on common systems.
    "https://app.localhost./cb",
    "https://0.0.0.0/cb",
    "https://[::]/cb",
  ])("flags %s, https on this computer, as a return to this computer", uri => {
    const app: KnownApp = { ...documentApp, redirectUris: [uri] };
    expect(consentFacts(app, uri)).toMatchObject({
      returnsToThisComputer: true,
    });
  });

  it.each([
    "https://app.chat.example.co.uk/api/mcp/auth_callback",
    // Near misses: names that only begin like this computer.
    "https://localhost.evil.example/cb",
    "https://127.evil.com/cb",
  ])("does not flag %s, a host elsewhere", uri => {
    const app: KnownApp = { ...documentApp, redirectUris: [uri] };
    expect(consentFacts(app, uri)).toMatchObject({
      returnsToThisComputer: false,
    });
  });

  it("builds nothing for a place whose registered domain can't be worked out", () => {
    // A host the address rules refuse, given directly: consent never shows
    // it as though its domain were known.
    const unreadable: KnownApp = { ...documentApp, host: "login..example.net" };
    expect(
      consentFacts(
        unreadable,
        "https://app.chat.example.co.uk/api/mcp/auth_callback"
      )
    ).toBeNull();
  });

  it("builds nothing for an address the app may not return to", () => {
    expect(consentFacts(documentApp, "https://evil.example.com/cb")).toBeNull();
  });

  it("names no publisher for an app added by hand", () => {
    const byHand: KnownApp = {
      id: "a-2",
      kind: "by-hand",
      clientId: "nextly-app-0123456789abcdefABCDEF",
      name: "Gemini CLI",
      host: null,
      redirectUris: ["http://127.0.0.1:7777/oauth/callback"],
      detailsHash: null,
    };
    expect(
      consentFacts(byHand, "http://127.0.0.1:40000/oauth/callback")
    ).toEqual({
      kind: "by-hand",
      name: "Gemini CLI",
      publishedBy: null,
      returnsTo: { domain: "127.0.0.1", host: "127.0.0.1:40000" },
      hostsDiffer: false,
      domainsDiffer: false,
      returnsToThisComputer: true,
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
