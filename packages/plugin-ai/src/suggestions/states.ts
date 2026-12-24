/**
 * A suggestion's states, and how long each is kept.
 *
 * `waiting` for a person; `outdated` once its target's field changed after it
 * was made (back to `waiting` if the field changes back); `accepting` while
 * a person's accept has claimed it and its save hasn't finished (back to what
 * it was if the save fails); `accepted` once that save is done. Dismissing one
 * removes it at once, so `dismissed` is a state a suggestion passes through
 * and is never stored in.
 */
const SUGGESTION_STATES = [
  "waiting",
  "outdated",
  "accepting",
  "accepted",
  "dismissed",
] as const;

/** @experimental One of {@link SUGGESTION_STATES}. */
export type AISuggestionState = (typeof SUGGESTION_STATES)[number];

/** The states a suggestion is still open in: a person may accept or dismiss it. */
export const OPEN_STATES: readonly AISuggestionState[] = [
  "waiting",
  "outdated",
];

/** Days an open suggestion is kept after it was made, then removed. */
const OPEN_KEPT_DAYS = 30;

/**
 * Months an accepted suggestion is kept after it was accepted, as the AI cost
 * records are: the record of a person's review of what AI made.
 */
const ACCEPTED_KEPT_MONTHS = 13;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Open suggestions made before this are removed: {@link OPEN_KEPT_DAYS} days before `now`. */
export function openExpiredBefore(now: Date): Date {
  return new Date(now.getTime() - OPEN_KEPT_DAYS * DAY_MS);
}

/**
 * Accepted suggestions accepted before this are removed: the same day and
 * time {@link ACCEPTED_KEPT_MONTHS} months before `now`, in UTC, the last day
 * of that month where it is shorter (31 March less one month is 28 or 29
 * February, never 3 March).
 */
export function acceptedExpiredBefore(now: Date): Date {
  const shifted = new Date(now.getTime());
  const day = shifted.getUTCDate();
  shifted.setUTCDate(1);
  shifted.setUTCMonth(shifted.getUTCMonth() - ACCEPTED_KEPT_MONTHS);
  const lastDay = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0)
  ).getUTCDate();
  shifted.setUTCDate(Math.min(day, lastDay));
  return shifted;
}
