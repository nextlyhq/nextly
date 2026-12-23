/**
 * The Activity log's times, in the site's time zone: which day a row falls
 * on, its clock time, the day headings, and the instants a date filter asks
 * the read for.
 *
 * Pure: every function takes the zone it works in, so a row written at 23:30
 * UTC on a site five hours ahead is filed under the next day whatever zone
 * the reader's browser is in.
 *
 * @module components/features/activity-log/activity-log-time
 */

/** A calendar day in the site's zone, as `YYYY-MM-DD`. */
export type DayKey = string;

/** The site's zone and how it writes a clock time. */
export interface SiteClock {
  /** An IANA zone, such as `Europe/London`. */
  timeZone: string;
  /** Whether times are written on a 12-hour clock; the locale's choice when absent. */
  hour12?: boolean;
}

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The parts of `at` as a clock in `timeZone` shows them. */
function partsIn(at: Date, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const out: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") out[part.type] = Number(part.value);
  }
  return out;
}

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
function offsetAt(at: Date, timeZone: string): number {
  const p = partsIn(at, timeZone);
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Whether `value` is a real calendar day written `YYYY-MM-DD`. */
export function isDayKey(value: string): boolean {
  const match = DAY_KEY.exec(value);
  if (!match) return false;
  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
  );
}

/** The day `at` falls on in `timeZone`. */
export function dayKeyOf(at: Date, timeZone: string): DayKey {
  const p = partsIn(at, timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The day `days` after `day` (before, when negative). */
export function addDays(day: DayKey, days: number): DayKey {
  const [year, month, date] = day.split("-").map(Number);
  const at = new Date(Date.UTC(year, month - 1, date) + days * MS_PER_DAY);
  return at.toISOString().slice(0, 10);
}

/**
 * The instant a clock in `timeZone` reads `ms` milliseconds into `day`. The
 * zone's offset is read at the guess and again at the answer, so a day a
 * clock change falls on is still measured from its own midnight.
 */
function instantInDay(day: DayKey, ms: number, timeZone: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  const wall = Date.UTC(year, month - 1, date) + ms;
  const first = wall - offsetAt(new Date(wall), timeZone);
  return new Date(wall - offsetAt(new Date(first), timeZone));
}

/** How far past a day's computed start its first instant can lie: a clock change. */
const MAX_SHIFT_MS = 3 * 60 * 60 * 1000;

/**
 * The first instant of `day` in `timeZone`. Where the zone's clocks skip
 * midnight (Chile and Cuba move from 00:00 straight to 01:00), the day has
 * no midnight, and its first instant is the moment the clocks jump: found by
 * asking the zone which day each instant falls on, never by subtracting an
 * offset from a midnight that never happened.
 */
export function startOfDay(day: DayKey, timeZone: string): Date {
  const guess = instantInDay(day, 0, timeZone);
  if (dayKeyOf(guess, timeZone) === day) return guess;
  // The guess fell in the day before: the first instant of `day` lies after
  // it, within a clock change's reach, and is found by halving.
  let before = guess.getTime();
  let after = before + MAX_SHIFT_MS;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (dayKeyOf(new Date(middle), timeZone) < day) before = middle;
    else after = middle;
  }
  return new Date(after);
}

/** The last millisecond of `day` in `timeZone`. */
export function endOfDay(day: DayKey, timeZone: string): Date {
  return new Date(startOfDay(addDays(day, 1), timeZone).getTime() - 1);
}

/** "7 Dec", with the year when it is not `thisYear`'s. */
function shortDay(day: DayKey, thisYear: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    ...(String(year) === thisYear ? {} : { year: "numeric" }),
  }).format(new Date(Date.UTC(year, month - 1, date)));
  return text;
}

/** A day as a range names it: "1 Dec", with the year when not `today`'s. */
export function dayLabel(day: DayKey, today: DayKey): string {
  return shortDay(day, today.slice(0, 4));
}

/** A day group's heading: "Today, 7 Dec", "Yesterday, 6 Dec", "4 Dec". */
export function dayHeading(day: DayKey, today: DayKey): string {
  const thisYear = today.slice(0, 4);
  const short = shortDay(day, thisYear);
  if (day === today) return `Today, ${short}`;
  if (day === addDays(today, -1)) return `Yesterday, ${short}`;
  return short;
}

/** A row's time on the site's clock: "11:24". */
export function clockTime(at: Date, clock: SiteClock): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: clock.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    ...(clock.hour12 === undefined ? {} : { hour12: clock.hour12 }),
  }).format(at);
}

/** When a row happened, to the second: "7 Dec 2026, 11:20:51". */
export function fullWhen(at: Date, clock: SiteClock): string {
  const day = shortDay(dayKeyOf(at, clock.timeZone), "");
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: clock.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    ...(clock.hour12 === undefined ? {} : { hour12: clock.hour12 }),
  }).format(at);
  return `${day}, ${time}`;
}

/** The zone as the page names it: "Europe/London (GMT)". */
export function zoneLabel(timeZone: string, at: Date): string {
  const short = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    timeZoneName: "short",
  })
    .formatToParts(at)
    .find(part => part.type === "timeZoneName")?.value;
  return short && short !== timeZone ? `${timeZone} (${short})` : timeZone;
}
