/**
 * Waiting for Nextly's start from inside an open transaction is refused, and
 * that refusal is the caller's mistake, not a start that failed: it is never
 * recorded as one, so it never reads as Nextly unavailable (which would
 * answer a 503 and keep a page's last good version for what is a bug).
 *
 * @module __tests__/start-wait-refusal-not-a-start-failure
 */
import { afterEach, describe, expect, it } from "vitest";

import { container } from "../di/container";
import { isNextlyUnavailable } from "../errors/unavailable";
import { getCachedNextly, registerNextlyStart } from "../init";
import { isStartFailure } from "../init/start-failure";

afterEach(() => {
  container.clear();
  delete (globalThis as { __nextly_start?: unknown }).__nextly_start;
});

describe("the start-wait refusal inside a transaction", () => {
  it("is thrown as the caller's mistake, never recorded as a failed start", async () => {
    // A start the app registered, not yet begun, and the calling flow inside
    // one of the adapter's transactions.
    registerNextlyStart(() => new Promise(() => undefined));
    container.registerSingleton("adapter", () => ({
      transactionOpenInFlow: () => true,
    }));

    const refused = await getCachedNextly().then(
      () => undefined,
      (error: unknown) => error
    );
    expect(refused).toMatchObject({
      code: "INTERNAL_ERROR",
      logContext: expect.objectContaining({
        reason: "start-awaited-inside-transaction",
      }),
    });
    expect(isStartFailure(refused)).toBe(false);
    expect(isNextlyUnavailable(refused)).toBe(false);
  });
});
