/**
 * Refuse to wait for Nextly's start from inside an open transaction.
 *
 * `whenServicesRegistered()`, `getCachedNextly()` and the public-address
 * readers built on it wait for the start when it has not finished. Awaited
 * inside a transaction, that wait leaves the transaction open and idle, its
 * locks held, for as long as the start takes; a start that never finishes
 * holds them for good, and every save of the same content queues behind it.
 * Waiting first and opening the transaction after is always possible.
 *
 * A call that would not wait (the start is done) passes untouched. One that
 * would wait is a mistake in the calling code: refused at once in development
 * and tests, naming the caller, so it is found before it ships; logged once
 * in production, and let go on, since a refusal there would turn a slow start
 * into a failed save.
 *
 * @module di/start-wait-guard
 */
import { NextlyError } from "../errors/nextly-error";
import { getNextlyLogger } from "../observability/logger";

import { container } from "./container";

/** The callers already logged in production, so each is logged once. */
const logged = new Set<string>();

/** Whether the calling async flow is inside a transaction on the adapter. */
function insideTransaction(): boolean {
  if (!container.has("adapter")) return false;
  const adapter = container.get<{ transactionOpenInFlow?(): boolean }>(
    "adapter"
  );
  return adapter.transactionOpenInFlow?.() === true;
}

/**
 * Refuse, or log once in production, when `caller` is about to wait for the
 * start inside an open transaction. Call it only where the call WILL wait.
 *
 * @throws NextlyError `INTERNAL_ERROR` outside production when it would wait
 *   inside a transaction
 */
/** The reason the refusal carries, which {@link isStartWaitRefusal} reads. */
const START_WAIT_REFUSAL = "start-awaited-inside-transaction";

/**
 * Whether `error` is this guard's refusal: a caller's mistake, not a start
 * that failed, so a start-failure record must leave it out.
 */
export function isStartWaitRefusal(error: unknown): boolean {
  return (
    NextlyError.is(error) && error.logContext?.reason === START_WAIT_REFUSAL
  );
}

export function refuseStartWaitInsideTransaction(caller: string): void {
  if (!insideTransaction()) return;
  const logMessage = `${caller} waits for Nextly's start, and it was called inside an open transaction: the transaction would sit idle holding its locks until the start finishes. Wait for the start first, then open the transaction.`;
  if (process.env.NODE_ENV === "production") {
    if (logged.has(caller)) return;
    logged.add(caller);
    getNextlyLogger().warn({
      kind: "start-awaited-inside-transaction",
      message: logMessage,
      caller,
    });
    return;
  }
  throw NextlyError.internal({
    logContext: {
      reason: START_WAIT_REFUSAL,
      caller,
      detail: logMessage,
    },
  });
}
