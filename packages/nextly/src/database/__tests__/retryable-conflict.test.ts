/**
 * Whether a transaction's failure is a conflict a new attempt can get past,
 * read from the driver's error or from the `NextlyError` a write made of it.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import { isRetryableConflict } from "../retryable-conflict";

/** A driver error carrying `code`. */
function driver(code: string): Error {
  return Object.assign(new Error("driver"), { code });
}

describe("isRetryableConflict", () => {
  it("answers yes for a deadlock and a serialization failure from the driver", () => {
    expect(isRetryableConflict("postgresql", driver("40P01"))).toBe(true);
    expect(isRetryableConflict("postgresql", driver("40001"))).toBe(true);
    expect(isRetryableConflict("mysql", driver("ER_LOCK_DEADLOCK"))).toBe(true);
  });

  it("answers yes for the NextlyError a write made of one", () => {
    const made = NextlyError.conflict({
      reason: "state",
      message: "The operation could not be completed. Please retry.",
      logContext: { dbKind: "deadlock", dialect: "mysql" },
    });
    expect(isRetryableConflict("mysql", made)).toBe(true);
  });

  it("answers no for any other failure", () => {
    expect(isRetryableConflict("postgresql", driver("23505"))).toBe(false);
    expect(
      isRetryableConflict(
        "postgresql",
        NextlyError.conflict({ reason: "state", message: "Taken." })
      )
    ).toBe(false);
    expect(isRetryableConflict("sqlite", new Error("boom"))).toBe(false);
  });
});
