/**
 * The sign-in request's sizes against the one-time secret that will carry
 * it: everything an authorize request brings, at its longest, fits in the
 * 1 KB a secret's data may hold, and the validators take their caps from
 * that one budget rather than from numbers of their own.
 */
import { describe, expect, it } from "vitest";

import { readClientId } from "../client-id";
import {
  MAX_CLIENT_ID_LENGTH,
  MAX_REDIRECT_URI_LENGTH,
  SECRET_DATA_MAX_BYTES,
  SIGN_IN_REQUEST_BUDGET,
} from "../limits";
import { readRedirectUri } from "../redirect-uri";

/** A value of `length` printable characters, none needing escape in JSON. */
const filled = (length: number) => "a".repeat(length);

describe("the sign-in request budget", () => {
  it("fits every part at its longest into one secret's data, as JSON", () => {
    // The shape the request is carried in: one short key per part. Long keys
    // would eat the margin, so the margin is measured with them too.
    const worst = Object.fromEntries(
      Object.entries(SIGN_IN_REQUEST_BUDGET).map(([key, length]) => [
        key,
        filled(length),
      ])
    );
    const bytes = Buffer.byteLength(JSON.stringify(worst), "utf8");
    expect(bytes).toBeLessThanOrEqual(SECRET_DATA_MAX_BYTES);
  });

  it("is what the client ID check enforces: the longest is accepted, one more is not", () => {
    const at = `https://app.example.com/${filled(MAX_CLIENT_ID_LENGTH - "https://app.example.com/".length)}`;
    expect(at).toHaveLength(SIGN_IN_REQUEST_BUDGET.clientId);
    expect(readClientId(at, new Set()).kind).toBe("metadata-document");
    expect(readClientId(`${at}b`, new Set())).toEqual({
      kind: "refused",
      reason: "too-long",
    });
  });

  it("is what the redirect check enforces: the longest is accepted, one more is not", () => {
    const at = `https://app.example.com/${filled(MAX_REDIRECT_URI_LENGTH - "https://app.example.com/".length)}`;
    expect(at).toHaveLength(SIGN_IN_REQUEST_BUDGET.redirectUri);
    expect(readRedirectUri(at).ok).toBe(true);
    expect(readRedirectUri(`${at}b`)).toEqual({
      ok: false,
      reason: "too-long",
    });
  });
});
