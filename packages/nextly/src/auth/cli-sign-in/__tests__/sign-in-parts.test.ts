/**
 * The small rules the command line's sign-in stands on: the PKCE check that
 * only the command line that started a browser sign-in can finish it, the
 * redirect that may only lead back to this machine, the short code a person
 * types for a phone sign-in, and the approximate place the sign-in pages
 * show.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { approximatePlace } from "../place";
import { isPkceChallenge, pkceVerifierHolds } from "../pkce";
import { loopbackRedirect } from "../loopback";
import { formatUserCode, newUserCode, normalizeUserCode } from "../user-code";

const verifier = "a".repeat(20) + "-._~" + "B0".repeat(10);
const challengeOf = (value: string) =>
  createHash("sha256").update(value).digest("base64url");

describe("the PKCE check", () => {
  it("holds for the verifier whose SHA-256 is the challenge", () => {
    expect(pkceVerifierHolds(verifier, challengeOf(verifier))).toBe(true);
  });

  it("fails for any other verifier", () => {
    expect(pkceVerifierHolds(`${verifier}x`, challengeOf(verifier))).toBe(
      false
    );
  });

  it("fails for the challenge itself sent back as the verifier (plain is not accepted)", () => {
    const challenge = challengeOf(verifier);
    expect(pkceVerifierHolds(challenge, challenge)).toBe(false);
  });

  it.each([
    ["too short", "a".repeat(42)],
    ["too long", "a".repeat(129)],
    ["a character outside the unreserved set", `${"a".repeat(43)}+`],
  ])("refuses a verifier %s", (_case, bad) => {
    expect(pkceVerifierHolds(bad, challengeOf(bad))).toBe(false);
  });

  it("knows a challenge by its shape: 43 base64url characters", () => {
    expect(isPkceChallenge(challengeOf(verifier))).toBe(true);
    expect(isPkceChallenge(`${challengeOf(verifier)}=`)).toBe(false);
    expect(isPkceChallenge("short")).toBe(false);
  });
});

describe("the redirect back to the command line", () => {
  it.each(["http://127.0.0.1:49152/callback", "http://[::1]:49152/callback"])(
    "is accepted on a loopback address with a port: %s",
    address => {
      expect(loopbackRedirect(address)?.href).toBe(address);
    }
  );

  it.each([
    ["a host name, which could resolve anywhere", "http://localhost:49152/cb"],
    ["another machine", "http://192.168.1.10:49152/callback"],
    ["https, which no loopback listener serves", "https://127.0.0.1:49152/cb"],
    ["no port", "http://127.0.0.1/callback"],
    ["a privileged port", "http://127.0.0.1:1023/callback"],
    ["a user name", "http://user@127.0.0.1:49152/callback"],
    ["a query of its own", "http://127.0.0.1:49152/callback?next=x"],
    ["a fragment", "http://127.0.0.1:49152/callback#x"],
    [
      "the loopback address spelled as a number, which the parser rewrites",
      "http://2130706433:49152/cb",
    ],
    [
      "127.0.0.2, a loopback the listener does not bind",
      "http://127.0.0.2:49152/cb",
    ],
    ["not an address", "not a url"],
  ])("is refused with %s", (_case, address) => {
    expect(loopbackRedirect(address)).toBeNull();
  });
});

describe("the phone sign-in code", () => {
  it("is eight letters from an alphabet without vowels or look-alikes, shown in two halves", () => {
    for (let i = 0; i < 50; i++) {
      const code = newUserCode();
      expect(code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
      expect(formatUserCode(code)).toBe(`${code.slice(0, 4)}-${code.slice(4)}`);
    }
  });

  it("differs from one sign-in to the next", () => {
    const codes = new Set(Array.from({ length: 50 }, newUserCode));
    expect(codes.size).toBe(50);
  });

  it("is read back however the person typed it: case, dash and spaces", () => {
    expect(normalizeUserCode(" bcdf-ghjk ")).toBe("BCDFGHJK");
    expect(normalizeUserCode("BCDF GHJK")).toBe("BCDFGHJK");
  });

  it.each([
    ["too short", "BCDF-GHJ"],
    ["too long", "BCDF-GHJKL"],
    ["a vowel", "BCDF-GHJA"],
    ["a digit", "BCDF-GHJ1"],
  ])("is not a code when %s", (_case, typed) => {
    expect(normalizeUserCode(typed)).toBeNull();
  });
});

describe("the approximate place", () => {
  const request = (headers: Record<string, string>) =>
    new Request("https://site.example/", { headers });

  it("is the platform's city and country when the site trusts its proxy", () => {
    expect(
      approximatePlace(
        request({
          "x-vercel-ip-city": "S%C3%A3o%20Paulo",
          "x-vercel-ip-country": "BR",
        }),
        { trustProxy: true }
      )
    ).toBe("São Paulo, BR");
    expect(
      approximatePlace(
        request({ "cf-ipcity": "Lahore", "cf-ipcountry": "PK" }),
        {
          trustProxy: true,
        }
      )
    ).toBe("Lahore, PK");
  });

  it("is the country alone when the platform names no city", () => {
    expect(
      approximatePlace(request({ "cf-ipcountry": "DE" }), { trustProxy: true })
    ).toBe("DE");
  });

  it("is unknown when the site does not trust its proxy, whatever the headers claim", () => {
    expect(
      approximatePlace(
        request({ "x-vercel-ip-city": "Paris", "x-vercel-ip-country": "FR" }),
        { trustProxy: false }
      )
    ).toBeNull();
  });

  it("is unknown without the platform's headers: never the client's address", () => {
    expect(
      approximatePlace(request({ "x-forwarded-for": "203.0.113.9" }), {
        trustProxy: true,
      })
    ).toBeNull();
  });

  it.each([
    ["an unknown country", { "cf-ipcountry": "XX" }],
    ["Tor, which names no place", { "cf-ipcountry": "T1" }],
    ["a country that is not a code", { "cf-ipcountry": "<b>FR</b>" }],
  ])("is unknown for %s", (_case, headers) => {
    expect(approximatePlace(request(headers), { trustProxy: true })).toBeNull();
  });

  it("drops a city carrying control characters or too long to be one", () => {
    expect(
      approximatePlace(
        request({ "cf-ipcity": "Paris%0AApprove%20now", "cf-ipcountry": "FR" }),
        { trustProxy: true }
      )
    ).toBe("FR");
    expect(
      approximatePlace(
        request({ "cf-ipcity": "a".repeat(81), "cf-ipcountry": "FR" }),
        { trustProxy: true }
      )
    ).toBe("FR");
  });
});
