/**
 * What an audit row records about an app added by hand: a key for each fact,
 * each short enough for core to keep, and a value too long for it recorded
 * shortened, never left out.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  APP_AUDIT_KEYS,
  AUDIT_VALUE_MAX,
  appAuditFacts,
  auditValue,
} from "../audit-facts";

/** Ten different https addresses of 255 characters, the longest accepted. */
const LONGEST = Array.from({ length: 10 }, (_, n) => {
  const start = `https://app.example.com/callback/${n}/`;
  return `${start}${"a".repeat(255 - start.length)}`;
});

describe("an app's audit facts", () => {
  it("gives each return address a key of its own, every one kept whole", () => {
    const facts = appAuditFacts({
      id: "01a2b000-0000-7000-8000-000000000001",
      name: "Long Addresses",
      redirectUris: LONGEST,
    });
    expect(facts).toEqual({
      appId: "01a2b000-0000-7000-8000-000000000001",
      appName: "Long Addresses",
      appNameSha256: `sha256 ${createHash("sha256").update("Long Addresses", "utf8").digest("hex")}, 14 characters`,
      ...Object.fromEntries(
        LONGEST.map((address, n) => [`redirectUri${n + 1}`, address])
      ),
    });
    for (const value of Object.values(facts)) {
      expect(value.length).toBeLessThanOrEqual(AUDIT_VALUE_MAX);
    }
  });

  it("declares every key it writes", () => {
    const facts = appAuditFacts({
      id: "a",
      name: "b",
      redirectUris: LONGEST,
    });
    expect(APP_AUDIT_KEYS).toEqual(Object.keys(facts));
  });

  it("keeps a value that fits as it is", () => {
    const fits = "x".repeat(AUDIT_VALUE_MAX);
    expect(auditValue(fits)).toBe(fits);
  });

  it("records a value too long to keep shortened, saying so, with its length and hash", () => {
    const long = `https://app.example.com/${"b".repeat(300)}`;
    const hash = createHash("sha256").update(long, "utf8").digest("hex");

    const shown = auditValue(long);
    expect(shown.length).toBeLessThanOrEqual(AUDIT_VALUE_MAX);
    expect(shown.startsWith("https://app.example.com/bbb")).toBe(true);
    expect(shown).toContain(`shortened from ${long.length} characters`);
    expect(shown).toContain(hash);

    // Two long values with the same start are still told apart.
    const other = `${long.slice(0, -1)}c`;
    expect(auditValue(other)).not.toBe(shown);
  });

  it("never cuts a character in two", () => {
    // With and without one letter first, so the cut falls on either half of
    // an emoji's surrogate pair.
    for (const lead of ["", "a"]) {
      const shown = auditValue(`${lead}${"🤖".repeat(200)}`);
      expect(shown.length).toBeLessThanOrEqual(AUDIT_VALUE_MAX);
      // A lone half of a surrogate pair is not well-formed text.
      expect(shown.isWellFormed(), JSON.stringify(lead)).toBe(true);
    }
  });
});
