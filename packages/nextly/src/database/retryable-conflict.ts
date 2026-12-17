/**
 * Whether a transaction ended on a conflict another attempt can get past:
 * a deadlock, where the database chose this transaction to abort so another
 * could go on, or a serialization failure. Read from the driver's own error
 * or from the `NextlyError` a write turned it into, so a caller retrying a
 * whole transaction of its own asks one rule whichever reached it.
 *
 * @module database/retryable-conflict
 */
import { NextlyError } from "../errors/nextly-error";
import type { SupportedDialect } from "../types/database";

import { toDbError } from "./errors";

/** The kinds another attempt of the whole transaction can get past. */
const RETRYABLE = new Set(["deadlock", "serialization-failure"]);

/**
 * @experimental Whether `error`, which ended a transaction on `dialect`, is a
 * deadlock or a serialization failure: one a new attempt of the whole
 * transaction can get past.
 */
export function isRetryableConflict(
  dialect: SupportedDialect,
  error: unknown
): boolean {
  if (NextlyError.is(error)) {
    return RETRYABLE.has(String(error.logContext?.dbKind));
  }
  return RETRYABLE.has(toDbError(dialect, error).kind);
}
