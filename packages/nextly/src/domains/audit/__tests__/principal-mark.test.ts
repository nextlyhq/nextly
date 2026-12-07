/**
 * The mark that tells one plugin-defined person from another in the Activity
 * log's words: keyed by the install's secret, stable while it stands, and
 * never made without one.
 *
 * @module domains/audit/__tests__/principal-mark.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetEnvCache } from "../../../shared/lib/env";
import { principalMark } from "../principal-mark";

function withSecret(secret: string): void {
  vi.stubEnv("NEXTLY_SECRET", secret);
  _resetEnvCache();
}

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
});

describe("a plugin-defined person's mark", () => {
  it("is short, stable for one person, different for another, and never their id", () => {
    withSecret("a".repeat(40));
    const ana = principalMark("shop:customer", "ana@example.com");
    expect(ana).toMatch(/^[0-9a-f]{6}$/);
    expect(principalMark("shop:customer", "ana@example.com")).toBe(ana);
    expect(principalMark("shop:customer", "ben@example.com")).not.toBe(ana);
  });

  it("changes with the secret, so it can't be worked out without it", () => {
    withSecret("a".repeat(40));
    const underA = principalMark("shop:customer", "ana@example.com");
    withSecret("b".repeat(40));
    expect(principalMark("shop:customer", "ana@example.com")).not.toBe(underA);
  });

  it("is not made while no secret is set", () => {
    withSecret("");
    expect(principalMark("shop:customer", "ana@example.com")).toBeNull();
  });
});
