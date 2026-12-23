/**
 * Which period of a dated price list is in effect on a day: the latest whose
 * `since` is on or before it, a period without `since` counting from the
 * start. One rule for every reader, so the price billing estimates a run with
 * and the price the AI settings show are the same. Imports nothing, so the
 * admin's pages can use it too.
 *
 * @module budgets/price-period
 */

/**
 * The period in effect on `day` (`YYYY-MM-DD`), or null where none is yet.
 * Dates as `YYYY-MM-DD` compare as text in date order.
 */
export function periodOn<P extends { readonly since?: string }>(
  periods: readonly P[] | undefined,
  day: string
): P | null {
  let found: P | null = null;
  for (const period of periods ?? []) {
    const starts = period.since ?? "";
    if (starts <= day && (found === null || starts >= (found.since ?? ""))) {
      found = period;
    }
  }
  return found;
}
