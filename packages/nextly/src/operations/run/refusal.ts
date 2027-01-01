/**
 * A refusal an operation's own code makes: the run could go ahead once something named is fixed,
 * such as an entry read again, so it ends as `refused` (exit 2) and not as a failure (exit 1).
 *
 * An operation throws `refusal(error)` from its `plan` or its `run`, only where nothing was changed.
 *
 * @module operations/run/refusal
 * @experimental
 */
const REFUSALS = new WeakSet<object>();

/** `error`, marked as the operation's own refusal of the run. */
export function refusal<E extends Error>(error: E): E {
  REFUSALS.add(error);
  return error;
}

/** Whether `error` is an operation's own refusal of its run. */
export const isRefusal = (error: unknown): boolean =>
  typeof error === "object" && error !== null && REFUSALS.has(error);
