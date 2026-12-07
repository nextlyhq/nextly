/**
 * Whether a value about to be written is the value already stored, read as
 * the dialects hand stored values back.
 *
 * @module shared/lib/same-stored-value
 */

/**
 * Whether two stored values are the same value, read as the dialects return
 * them: a flag as 0/1 on SQLite, a moment as text or a Date, a JSON value as
 * text. Only for deciding whether a field moved; nothing compared is kept.
 */
export function sameStoredValue(stored: unknown, next: unknown): boolean {
  const a = normalised(stored);
  const b = normalised(next);
  if (typeof a === "boolean" || typeof b === "boolean") {
    return Number(a ?? 0) === Number(b ?? 0);
  }
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function normalised(value: unknown): unknown {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return value;
  // An instant, or a calendar day as a date field is sent, which `Date.parse`
  // reads as that day's UTC midnight: how a date column stores it.
  const time = /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isNaN(time)) return time;
  if (value.startsWith("{") || value.startsWith("[")) {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}
