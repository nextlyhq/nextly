/**
 * A refusal thrown inside a service keeps its log details through the Direct
 * API.
 *
 * A hook or service throws a `NextlyError` carrying `logContext`, the service
 * flattens it into a public envelope, and the Direct API rebuilds an error from
 * that envelope. The rebuilt error chains the original as `cause`, but
 * `toLogJSON` serializes a cause as name, message and stack only, so the log
 * line read a bare "Not found." with the thrower's reason gone. Outside a
 * request no collector records the flattened error either, so the rebuilt
 * error's own `logContext` is the one place the reason can survive.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import {
  errorEnvelopeFields,
  errorFromServiceEnvelope,
} from "../../errors/from-service-envelope";
import { NextlyError } from "../../errors/nextly-error";
import type { Nextly } from "../nextly";

import {
  resetMocks,
  setupTestNextly,
  type TestMocks,
} from "./helpers/test-setup";

/** The refusal a plugin hook throws, as Page Builder does for a retired collection. */
function refusal(): NextlyError {
  return NextlyError.notFound({
    logContext: { reason: "x", collection: "layouts" },
  });
}

/**
 * A failed result exactly as a collection service builds one from a thrown
 * error: through the producers' own converter, so the test exercises what the
 * services attach rather than a hand-made literal.
 */
function failedResult(error: Error) {
  return {
    success: false as const,
    statusCode: NEXTLY_ERROR_STATUS.NOT_FOUND,
    message: error.message,
    data: null,
    ...errorEnvelopeFields(error),
  };
}

/** The error a call rejected with. */
async function rejectionOf(call: Promise<unknown>): Promise<NextlyError> {
  try {
    await call;
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
  throw new Error("expected the call to reject");
}

describe("a thrown error's logContext through the Direct API", () => {
  let nextly: Nextly;
  let mocks: TestMocks;
  let cleanup: () => void;

  beforeEach(() => {
    const setup = setupTestNextly();
    nextly = setup.nextly;
    mocks = setup.mocks;
    cleanup = setup.cleanup;
    resetMocks(mocks);
  });

  afterAll(() => {
    cleanup?.();
  });

  it("keeps the reason on a read", async () => {
    mocks.collectionsHandler.getEntry.mockResolvedValue(
      failedResult(refusal())
    );

    const error = await rejectionOf(
      nextly.findByID({ collection: "layouts", id: "1" })
    );
    const logged = error.toLogJSON("req-1");

    expect(logged.logContext).toMatchObject({
      reason: "x",
      collection: "layouts",
    });
  });

  it("keeps the reason on a write", async () => {
    mocks.collectionsHandler.createEntry.mockResolvedValue(
      failedResult(refusal())
    );

    const error = await rejectionOf(
      nextly.create({ collection: "layouts", data: { title: "t" } })
    );

    expect(error.toLogJSON("req-1").logContext).toMatchObject({ reason: "x" });
  });

  it("leaves the public message, code and status as they were", async () => {
    mocks.collectionsHandler.getEntry.mockResolvedValue(
      failedResult(refusal())
    );

    const error = await rejectionOf(
      nextly.findByID({ collection: "layouts", id: "1" })
    );
    const wire = error.toResponseJSON("req-1");

    expect(error.code).toBe("NOT_FOUND");
    expect(error.statusCode).toBe(NEXTLY_ERROR_STATUS.NOT_FOUND);
    expect(error.publicMessage).toBe("Not found.");
    expect(error.publicData).toBeUndefined();
    expect(wire).toEqual({
      code: "NOT_FOUND",
      message: "Not found.",
      requestId: "req-1",
    });
    expect(JSON.stringify(wire)).not.toContain("layouts");
  });
});

describe("the rebuilt error's own keys win over the cause's", () => {
  it("keeps the boundary's key where both name it", () => {
    const original = new NextlyError({
      code: "NOT_FOUND",
      publicMessage: "Not found.",
      logContext: { legacyMessage: "the thrower's", reason: "x" },
    });

    const rebuilt = errorFromServiceEnvelope(
      {
        statusCode: NEXTLY_ERROR_STATUS.NOT_FOUND,
        ...errorEnvelopeFields(original),
      },
      { legacyMessage: "the boundary's" }
    );

    expect(rebuilt.logContext).toEqual({
      legacyMessage: "the boundary's",
      reason: "x",
    });
  });

  it("keeps an access gate's refusal reason over the cause's", () => {
    const original = NextlyError.forbidden({ logContext: { reason: "x" } });

    const rebuilt = errorFromServiceEnvelope({
      statusCode: NEXTLY_ERROR_STATUS.FORBIDDEN,
      ...errorEnvelopeFields(original),
      refusalReason: "no-grant",
    });

    expect(rebuilt.logContext?.reason).toBe("no-grant");
  });
});
