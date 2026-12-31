/**
 * The months the ledger, its totals and the budgets are kept by: calendar
 * months in UTC, written `YYYY-MM`, so a month means the same on every server
 * whatever its time zone, and months compare as text in date order.
 */

/** A month as the ledger writes it: `2026-12`. */
export const MONTH: RegExp = /^\d{4}-(0[1-9]|1[0-2])$/;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** The UTC month `at` falls in. */
export function monthOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/** The UTC day `at` falls on, as `YYYY-MM-DD`: what a price's period is read by. */
export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The month `by` months after `month` (before it when negative). */
export function shiftMonth(month: string, by: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + by;
  return monthOf(new Date(Date.UTC(year, index, 1)));
}

/**
 * The day a month's budgets start again, the first of the next month, as a
 * message says it: `1 January 2027`. In UTC, as every month here is.
 */
export function startsAgainOn(month: string): string {
  const next = shiftMonth(month, 1);
  const name = MONTH_NAMES[Number(next.slice(5, 7)) - 1] ?? "";
  return `1 ${name} ${next.slice(0, 4)}`;
}

/**
 * The whole seconds from `now` until a month's budgets start again, at the
 * first of the next UTC month: what a refusal asks its caller to wait.
 */
export function secondsUntilNextMonth(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/** A month as a person reads it: `December 2026`. */
export function monthName(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? ""} ${month.slice(0, 4)}`;
}
