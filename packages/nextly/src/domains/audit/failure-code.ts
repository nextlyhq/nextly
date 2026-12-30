/**
 * Why something failed, as a code a row or a log line may keep. In a module of
 * its own that imports nothing, so naming a failure loads nothing of the runs
 * that record one.
 *
 * @module domains/audit/failure-code
 */

/** The error `error` wraps (a query error's driver error), if any. */
export function causeOf(error: unknown): unknown {
  return error !== null && typeof error === "object"
    ? (error as { cause?: unknown }).cause
    : undefined;
}

/**
 * Why a run failed, as a code a row may keep: the error's own `code`, or the
 * code of the driver error it wraps (a query error carries the database's own
 * as its cause), when it is a plain identifier or a five-character SQLSTATE
 * (`42703`); else the wrapped error's `errno`; otherwise the error's class
 * name. Never its message, which can carry a database's or a remote service's
 * text.
 */
export function failureCode(error: unknown): string {
  for (const source of [error, causeOf(error)]) {
    const code =
      source !== null && typeof source === "object"
        ? (source as { code?: unknown }).code
        : undefined;
    if (typeof code === "string" && isPlainCode(code)) return code;
  }
  const cause = causeOf(error);
  const errno =
    cause !== null && typeof cause === "object"
      ? (cause as { errno?: unknown }).errno
      : undefined;
  if (typeof errno === "number" && Number.isInteger(errno)) {
    return String(errno);
  }
  return error instanceof Error ? error.name : "unknown";
}

/** Whether `code` is an identifier-like code or a SQLSTATE, never free text. */
function isPlainCode(code: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(code) || /^[0-9A-Z]{5}$/.test(code)
  );
}
