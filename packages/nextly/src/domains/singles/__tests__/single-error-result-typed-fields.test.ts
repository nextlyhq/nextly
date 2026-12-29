// A Single's failure envelope carries the same typed fields a collection's does.
//
// The boundary rebuilds an error from the envelope's `code`. Recording only the
// status left a Single hook's `rateLimited()` taking the status fallback and
// reaching the caller as a generic 500, without the backoff a rate limit exists
// to communicate.

import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors";
import { errorFromServiceEnvelope } from "../../../errors/from-service-envelope";
import { buildSingleErrorResult } from "../services/single-utils";

describe("buildSingleErrorResult records the typed fields", () => {
  it("carries the code, status and public data of a rate limit", () => {
    const result = buildSingleErrorResult(
      NextlyError.rateLimited({ retryAfterSeconds: 30 }),
      "Failed to read single",
      "postgresql"
    );

    expect(result.code).toBe("RATE_LIMITED");
    expect(result.statusCode).toBe(429);
    expect(result.publicData).toEqual({ retryAfterSeconds: 30 });
  });

  it("round-trips through the boundary instead of becoming a 500", () => {
    // The half that matters to a caller: what the envelope records has to be
    // enough for the converter to rebuild the same error.
    const result = buildSingleErrorResult(
      NextlyError.authRequired(),
      "Failed to read single",
      "postgresql"
    );
    const rebuilt = errorFromServiceEnvelope(result);

    expect(rebuilt.code).toBe("AUTH_REQUIRED");
    expect(rebuilt.statusCode).toBe(401);
  });

  it("still carries per-field issues in the legacy field shape", () => {
    // The mirror: SingleResult's own `{field}` array predates the canonical
    // `{path}` one and its consumers still read it.
    const result = buildSingleErrorResult(
      NextlyError.validation({
        errors: [{ path: "title", code: "REQUIRED", message: "Required." }],
      }),
      "Failed to update single",
      "postgresql"
    );

    // The reason travels with the issue: a boundary normalising this array
    // would otherwise have to invent one, and REQUIRED would reach the client
    // as a generic INVALID.
    expect(result.errors).toEqual([
      { field: "title", code: "REQUIRED", message: "Required." },
    ]);
    expect(result.code).toBe("VALIDATION_ERROR");
  });

  it.each([
    ["postgresql", { code: "23505" }, "DUPLICATE", 409],
    ["postgresql", { code: "40P01" }, "CONFLICT", 409],
    ["mysql", { code: "ER_DUP_ENTRY", errno: 1062 }, "DUPLICATE", 409],
    ["mysql", { code: "ER_LOCK_DEADLOCK", errno: 1213 }, "CONFLICT", 409],
    ["sqlite", { code: "SQLITE_CONSTRAINT_UNIQUE" }, "DUPLICATE", 409],
  ] as const)(
    "answers what a %s database refused by its reason: %o",
    (dialect, driver, code, statusCode) => {
      const raw = Object.assign(new Error("driver text: a value"), driver);
      const result = buildSingleErrorResult(raw, "Failed", dialect);

      expect(result).toMatchObject({ success: false, code, statusCode });
      expect(result.message).not.toContain("driver text");
    }
  );

  it.each([
    ["postgresql", { code: "08006" }],
    ["postgresql", { code: "ECONNRESET" }],
    ["mysql", { code: "PROTOCOL_CONNECTION_LOST" }],
    ["mysql", { code: "ETIMEDOUT" }],
  ] as const)(
    "names no reason for a connection %s lost, whose write may be stored: %o",
    (dialect, driver) => {
      const raw = Object.assign(new Error("driver text"), driver);
      const result = buildSingleErrorResult(raw, "Failed", dialect);

      expect(result).toMatchObject({ success: false, statusCode: 500 });
      expect(result.code).toBeUndefined();
    }
  );

  it("names no reason for a statement refused after the write had committed", () => {
    const raw = Object.assign(new Error("driver text"), { code: "23505" });
    const result = buildSingleErrorResult(raw, "Failed", "postgresql", {
      written: true,
    });

    expect(result).toMatchObject({ success: false, statusCode: 500 });
    expect(result.code).toBeUndefined();
  });

  it("leaves the typed fields absent for an untyped error", () => {
    const result = buildSingleErrorResult(
      new Error("boom"),
      "Failed",
      "postgresql"
    );
    expect(result.code).toBeUndefined();
  });
});

describe("the Single boundaries rebuild the error rather than its status", () => {
  it("keeps a rate limit through the Direct API boundary", async () => {
    // Reconstructing from status alone dropped `publicData`, so the caller got
    // a 429 with no interval -- told to slow down without being told by how
    // much.
    const { createErrorFromSingleResult } = await import(
      "../../../direct-api/namespaces/helpers"
    );
    const result = buildSingleErrorResult(
      NextlyError.rateLimited({ retryAfterSeconds: 30 }),
      "Failed",
      "postgresql"
    );

    const err = createErrorFromSingleResult({
      success: false,
      statusCode: result.statusCode,
      code: result.code,
      message: result.message,
      publicData: result.publicData,
    });

    expect(err.code).toBe("RATE_LIMITED");
    expect(err.statusCode).toBe(429);
    expect(err.publicData).toEqual({ retryAfterSeconds: 30 });
  });

  it("still guesses from the status when no code was recorded", async () => {
    // The mirror: envelopes built by hand carry no code and must keep the
    // status-derived guess this boundary has always made.
    const { createErrorFromSingleResult } = await import(
      "../../../direct-api/namespaces/helpers"
    );
    const err = createErrorFromSingleResult({
      success: false,
      statusCode: 404,
      message: "Not found.",
    });
    expect(err.code).toBe("NOT_FOUND");
  });
});

describe("the Single boundaries keep an issue's code", () => {
  it("carries it through the Direct API's normalization", async () => {
    // `SingleResult.errors` carries the code now, but the boundary map that
    // converts `{field}` to `{path}` was dropping it again one layer up, so the
    // converter substituted a generic reason.
    const { createErrorFromSingleResult } = await import(
      "../../../direct-api/namespaces/helpers"
    );
    const result = buildSingleErrorResult(
      NextlyError.validation({
        errors: [{ path: "title", code: "REQUIRED", message: "Required." }],
      }),
      "Failed",
      "postgresql"
    );

    const err = createErrorFromSingleResult({
      success: false,
      statusCode: result.statusCode,
      code: result.code,
      message: result.message,
      errors: result.errors,
    });

    expect(
      (err.publicData as { errors: { code: string }[] }).errors[0].code
    ).toBe("REQUIRED");
  });
});
