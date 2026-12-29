/**
 * Reading a fetched client metadata document, and how long it is kept.
 */
import { describe, expect, it } from "vitest";

import {
  DOCUMENT_LIFETIME_DEFAULT_MS,
  DOCUMENT_LIFETIME_MAX_MS,
  DOCUMENT_LIFETIME_MIN_MS,
  DOCUMENT_MAX_BYTES,
  documentLifetimeMs,
  readClientDocument,
} from "../client-document";

const CLIENT_ID = "https://app.example/client.json";

/** A valid document, with `changes` over it. */
function body(changes: Record<string, unknown> = {}): string {
  return JSON.stringify({
    client_id: CLIENT_ID,
    client_name: "Example App",
    redirect_uris: ["https://app.example/cb", "http://127.0.0.1:5000/cb"],
    ...changes,
  });
}

describe("a client metadata document", () => {
  it("gives its name and return addresses when valid", () => {
    const read = readClientDocument(body(), CLIENT_ID);
    expect(read).toMatchObject({
      ok: true,
      document: {
        name: "Example App",
        redirectUris: ["https://app.example/cb", "http://127.0.0.1:5000/cb"],
      },
    });
  });

  it("accepts the optional members the site serves, and ignores the rest", () => {
    const read = readClientDocument(
      body({
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        logo_uri: "https://app.example/logo.png",
        jwks: { keys: [] },
      }),
      CLIENT_ID
    );
    expect(read.ok).toBe(true);
  });

  it("keeps the return addresses this site can use, and leaves out the rest", () => {
    const read = readClientDocument(
      body({
        redirect_uris: [
          "cursor://app/cb",
          "https://app.example/cb",
          "http://app.example/cb",
          // More than an app may have, none of them of use.
          ...Array.from({ length: 11 }, (_, i) => `app${i}://cb`),
        ],
      }),
      CLIENT_ID
    );
    expect(read).toMatchObject({
      ok: true,
      document: { redirectUris: ["https://app.example/cb"] },
    });
  });

  it("may prefer another way to prove itself where it lists `none` as one it supports", () => {
    expect(
      readClientDocument(
        body({
          token_endpoint_auth_method: "private_key_jwt",
          token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        }),
        CLIENT_ID
      ).ok
    ).toBe(true);
  });

  it.each([
    ["not-json", "{"],
    ["not-an-object", "[]"],
    ["not-an-object", "null"],
    ["client-id", body({ client_id: "https://app.example/other.json" })],
    ["client-id", body({ client_id: undefined })],
    ["shared-secret", body({ client_secret: "s3cret" })],
    ["client-name", body({ client_name: undefined })],
    ["client-name", body({ client_name: "\u202e\u200b " })],
    ["client-name", body({ client_name: "n".repeat(101) })],
    ["redirect-uris", body({ redirect_uris: [] })],
    ["redirect-uris", body({ redirect_uris: "https://app.example/cb" })],
    ["redirect-uris", body({ redirect_uris: ["cursor://app/cb"] })],
    ["redirect-uris", body({ redirect_uris: ["https://app.example/cb#x"] })],
    ["redirect-uris", body({ redirect_uris: ["https://app.example/cb", 1] })],
    [
      "redirect-uris",
      body({
        redirect_uris: Array.from(
          { length: 11 },
          (_, i) => `https://app.example/cb${i}`
        ),
      }),
    ],
    ["auth-method", body({ token_endpoint_auth_method: "private_key_jwt" })],
    [
      "auth-method",
      body({ token_endpoint_auth_method: "client_secret_basic" }),
    ],
    [
      "auth-method",
      body({
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
      }),
    ],
    [
      "auth-method",
      body({
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: "none",
      }),
    ],
    ["grant-types", body({ grant_types: ["client_credentials"] })],
    ["response-types", body({ response_types: ["token"] })],
  ])("is refused as %s", (reason, text) => {
    expect(readClientDocument(text, CLIENT_ID)).toEqual({ ok: false, reason });
  });

  it("is refused past 5 KB however it arrived, and read at exactly 5 KB", () => {
    const base = body({ padding: "" });
    const fill = DOCUMENT_MAX_BYTES - Buffer.byteLength(base, "utf8");
    const exact = body({ padding: "p".repeat(fill) });
    expect(Buffer.byteLength(exact, "utf8")).toBe(DOCUMENT_MAX_BYTES);
    expect(readClientDocument(exact, CLIENT_ID).ok).toBe(true);
    expect(
      readClientDocument(body({ padding: "p".repeat(fill + 1) }), CLIENT_ID)
    ).toEqual({ ok: false, reason: "too-large" });
  });

  it("shows a name with its hidden characters taken out", () => {
    const read = readClientDocument(
      body({ client_name: "  Example\u202e\tApp\u200b " }),
      CLIENT_ID
    );
    expect(read).toMatchObject({ ok: true, document: { name: "Example App" } });
  });

  it("hashes what consent shows, and nothing else", () => {
    const hashOf = (text: string) => {
      const read = readClientDocument(text, CLIENT_ID);
      if (!read.ok) throw new Error(read.reason);
      return read.document.hash;
    };
    const base = hashOf(body());
    expect(hashOf(body({ logo_uri: "https://app.example/new.png" }))).toBe(
      base
    );
    expect(hashOf(body({ client_name: "Other App" }))).not.toBe(base);
    expect(
      hashOf(body({ redirect_uris: ["https://app.example/elsewhere"] }))
    ).not.toBe(base);
    // Nothing returns to an address left out, so consent never shows it.
    expect(
      hashOf(
        body({
          redirect_uris: [
            "https://app.example/cb",
            "http://127.0.0.1:5000/cb",
            "app://cb",
          ],
        })
      )
    ).toBe(base);
  });
});

describe("how long a document is kept", () => {
  it.each([
    [null, DOCUMENT_LIFETIME_DEFAULT_MS],
    ["public", DOCUMENT_LIFETIME_DEFAULT_MS],
    ["max-age=600", 600_000],
    ["public, Max-Age=7200", 7_200_000],
    ['max-age="900"', 900_000],
    ["max-age=10", DOCUMENT_LIFETIME_MIN_MS],
    ["max-age=0", DOCUMENT_LIFETIME_MIN_MS],
    ["max-age=31536000", DOCUMENT_LIFETIME_MAX_MS],
    ["no-store", DOCUMENT_LIFETIME_MIN_MS],
    ["max-age=600, no-cache", DOCUMENT_LIFETIME_MIN_MS],
    ["max-age=600, max-age=900", DOCUMENT_LIFETIME_DEFAULT_MS],
    ["max-age=abc", DOCUMENT_LIFETIME_DEFAULT_MS],
  ])("Cache-Control %j keeps it %d ms", (header, expected) => {
    expect(documentLifetimeMs(header)).toBe(expected);
  });

  it("holds the bounds the rules name: 5 minutes to 24 hours, 1 hour by default", () => {
    expect(DOCUMENT_LIFETIME_MIN_MS).toBe(5 * 60_000);
    expect(DOCUMENT_LIFETIME_MAX_MS).toBe(24 * 60 * 60_000);
    expect(DOCUMENT_LIFETIME_DEFAULT_MS).toBe(60 * 60_000);
  });
});
