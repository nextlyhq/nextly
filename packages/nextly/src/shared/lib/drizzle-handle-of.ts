/**
 * The Drizzle handle of a transaction, whichever kind the caller holds.
 *
 * A change runs in the adapter's transaction context or in a Drizzle
 * transaction, and a row written beside it needs Drizzle's handle on that
 * same transaction: the context's own `getDrizzle()`, or the handle itself.
 *
 * @module shared/lib/drizzle-handle-of
 */

/** The Drizzle handle of `tx`: a transaction context's own, or `tx` itself. */
export function drizzleHandleOf(tx: unknown): unknown {
  const context = tx as { getDrizzle?: () => unknown };
  return typeof context.getDrizzle === "function" ? context.getDrizzle() : tx;
}
