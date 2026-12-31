/**
 * The moments both schedule dialogs offer at one click: "Tomorrow 09:00" and
 * "Monday 09:00", each nine in the morning on the clock of the chosen zone.
 *
 * Each is a DATE on that zone's calendar with 09:00 after it, never an
 * instant plus some hours: on a night the clocks change a day is 23 or 25
 * hours long, and "24 hours on" would land on the wrong day or hour. The
 * wall time is turned into an instant by the dialog, in the zone, as any
 * typed time is.
 *
 * @module components/features/releases/schedule-quick-choices
 */
import { wallTimeIn } from "./release-timezone";

/** Which quick choice. */
export type ScheduleQuickChoice = "tomorrow" | "monday";

/** The quick choices, in the order the dialogs show them, with their words. */
export const SCHEDULE_QUICK_CHOICES: ReadonlyArray<{
  choice: ScheduleQuickChoice;
  label: string;
}> = [
  { choice: "tomorrow", label: "Tomorrow 09:00" },
  { choice: "monday", label: "Monday 09:00" },
];

/** The wall-clock time every quick choice picks. */
const QUICK_CHOICE_TIME = "09:00";

/**
 * The wall time a quick choice means at `now` in `zone`, as
 * `YYYY-MM-DDTHH:mm`: tomorrow, or the next Monday (a week on when today is
 * already Monday), at 09:00 on that zone's clock.
 */
export function quickChoiceWall(
  choice: ScheduleQuickChoice,
  now: number,
  zone: string
): string {
  const today = wallTimeIn(new Date(now), zone).slice(0, 10);
  const [year, month, day] = today.split("-").map(Number);
  // Calendar arithmetic in UTC, where every day is 24 hours long; only the
  // date is kept, so the zone's clock changes cannot reach it.
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  // Sunday is 0 and Monday 1: a Monday is 1 to 7 days ahead, never today.
  const ahead = choice === "tomorrow" ? 1 : (8 - date.getUTCDay()) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + ahead);
  return `${date.toISOString().slice(0, 10)}T${QUICK_CHOICE_TIME}`;
}
