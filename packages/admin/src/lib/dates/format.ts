export interface GlobalDateTimeConfig {
  timezone?: string;
  dateFormat?: string;
  timeFormat?: string;
  locale?: string;
}

export interface GlobalFormatDateOptions extends Intl.DateTimeFormatOptions {
  locale?: string;
}

const DATE_OPTION_KEYS: Array<keyof Intl.DateTimeFormatOptions> = [
  "weekday",
  "era",
  "year",
  "month",
  "day",
  "dateStyle",
];

const TIME_OPTION_KEYS: Array<keyof Intl.DateTimeFormatOptions> = [
  "hour",
  "minute",
  "second",
  "timeStyle",
  "hour12",
];

const ISO_DATE_TIME_WITH_OPTIONAL_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/;

const MYSQL_DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/;

const HAS_EXPLICIT_TIMEZONE = /(?:Z|[+-]\d{2}:\d{2})$/i;

let activeConfig: GlobalDateTimeConfig = {};

/**
 * Whether the platform can format in `timezone`.
 *
 * Exported because a caller that LABELS its output with the zone it asked for
 * has to know the zone was honoured. `formatGlobalDateTime` falls back to the
 * configured or local zone for an unusable one, which is right for rendering
 * and wrong for a caller that would then print a local time under a foreign
 * zone's name.
 */
export function isValidTimezone(timezone: string | undefined): boolean {
  if (!timezone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function resolveLocalTimezone(): string | undefined {
  if (typeof window === "undefined") return undefined;

  try {
    const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimezone(localTimezone) ? localTimezone : undefined;
  } catch {
    return undefined;
  }
}

function shouldDebugTimezone(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("NEXTLY_TZ_DEBUG") === "1";
  } catch {
    return false;
  }
}

function debugTimezone(stage: string, details: Record<string, unknown>): void {
  if (!shouldDebugTimezone()) return;
  console.debug(`[timezone][${stage}]`, details);
}

function hasAnyOptions(
  options: Intl.DateTimeFormatOptions,
  keys: Array<keyof Intl.DateTimeFormatOptions>
): boolean {
  return keys.some(key => options[key] !== undefined);
}

function buildConfiguredDateString(
  date: Date,
  locale: string,
  timezone: string | undefined,
  configuredFormat: string | undefined
): string | null {
  if (!configuredFormat) return null;

  const numericParts = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = numericParts.find(p => p.type === "year")?.value;
  const month = numericParts.find(p => p.type === "month")?.value;
  const day = numericParts.find(p => p.type === "day")?.value;

  if (!year || !month || !day) return null;

  switch (configuredFormat) {
    case "MM/DD/YYYY":
      return `${month}/${day}/${year}`;
    case "DD/MM/YYYY":
      return `${day}/${month}/${year}`;
    case "YYYY-MM-DD":
      return `${year}-${month}-${day}`;
    case "DD.MM.YYYY":
      return `${day}.${month}.${year}`;
    case "MMM DD, YYYY": {
      const shortMonth = new Intl.DateTimeFormat(locale, {
        timeZone: timezone,
        month: "short",
      }).format(date);
      return `${shortMonth} ${day}, ${year}`;
    }
    default:
      return null;
  }
}

function buildConfiguredTimeString(
  date: Date,
  locale: string,
  timezone: string | undefined,
  options: Intl.DateTimeFormatOptions,
  configuredTimeFormat: string | undefined
): string {
  const forceHour12 =
    configuredTimeFormat === "12h"
      ? true
      : configuredTimeFormat === "24h"
        ? false
        : undefined;

  if (options.timeStyle) {
    return new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      timeStyle: options.timeStyle,
      hour12: forceHour12 ?? options.hour12,
    }).format(date);
  }

  const showSeconds = options.second !== undefined;

  return new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    hour: options.hour ?? "2-digit",
    minute: options.minute ?? "2-digit",
    ...(showSeconds ? { second: options.second } : {}),
    hour12: forceHour12 ?? options.hour12,
  }).format(date);
}

/**
 * A stored time as a `Date`, or null: a time without a zone (ISO, or the
 * `YYYY-MM-DD HH:MM:SS` a MySQL column returns) is read as UTC, as the
 * server writes it. Exported so a list that writes a time and groups it by
 * day reads both from the same instant.
 */
export function parseDateInput(value: string | number | Date): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const raw = value.trim();
  if (!raw) return null;

  const normalizedInput = MYSQL_DATE_TIME.test(raw)
    ? raw.replace(" ", "T")
    : raw;

  const parseInput =
    ISO_DATE_TIME_WITH_OPTIONAL_ZONE.test(normalizedInput) &&
    !HAS_EXPLICIT_TIMEZONE.test(normalizedInput)
      ? `${normalizedInput}Z`
      : normalizedInput;

  const parsed = new Date(parseInput);
  if (Number.isNaN(parsed.getTime())) {
    debugTimezone("parse-failed", { raw, parseInput });
    return null;
  }

  debugTimezone("parsed", {
    raw,
    parseInput,
    iso: parsed.toISOString(),
  });

  return parsed;
}

export function setGlobalDateTimeConfig(config: GlobalDateTimeConfig): void {
  activeConfig = { ...config };
}

export function getGlobalDateTimeConfig(): GlobalDateTimeConfig {
  return activeConfig;
}

/**
 * The zone the admin shows a time in: `explicit` where the platform can
 * format in it, else the settings' zone, else the browser's. The one answer
 * every formatter here asks, so a time and the day it is grouped under are
 * read in the same zone.
 */
export function displayTimezone(explicit?: string): string | undefined {
  if (isValidTimezone(explicit)) return explicit;
  if (isValidTimezone(activeConfig.timezone)) return activeConfig.timezone;
  return resolveLocalTimezone();
}

/**
 * The calendar day `value` falls on in the admin's display zone
 * ({@link displayTimezone}), as `YYYY-MM-DD`, or null for a value that is not
 * a time. What a list grouped by day keys its days by, so an entry shown at
 * 7:55 PM on the 23rd is grouped under the 23rd whatever zone the browser
 * runs in.
 */
export function displayCalendarDay(
  value: string | number | Date
): string | null {
  const parsed = parseDateInput(value);
  if (!parsed) return null;
  // Numeric parts in a fixed locale, so the key is the same digits whatever
  // the admin's own locale writes them as.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: displayTimezone(),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(parsed);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(p => p.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  return year && month && day ? `${year}-${month}-${day}` : null;
}

/**
 * The day before a "YYYY-MM-DD" day, by the calendar alone: a day is not
 * always 24 hours, where the clocks change.
 */
export function calendarDayBefore(day: string): string {
  const noon = new Date(`${day}T12:00:00Z`);
  noon.setUTCDate(noon.getUTCDate() - 1);
  return noon.toISOString().slice(0, 10);
}

export function formatGlobalDateTime(
  value: string | number | Date | null | undefined,
  options: GlobalFormatDateOptions = {},
  fallback: string = "N/A"
): string {
  if (!value) return fallback;
  const configuredTimezone = isValidTimezone(activeConfig.timezone)
    ? activeConfig.timezone
    : undefined;

  const parsed = parseDateInput(value);
  if (!parsed) return fallback;

  const { locale: localeFromOptions, ...intlOptions } = options;
  const locale = localeFromOptions ?? activeConfig.locale ?? "en-US";
  // Explicit, then the settings' zone, then the browser's: the same answer
  // the History panel groups its days by.
  const timezone = displayTimezone(intlOptions.timeZone);

  const hasDate = hasAnyOptions(intlOptions, DATE_OPTION_KEYS);
  const hasTime = hasAnyOptions(intlOptions, TIME_OPTION_KEYS);

  const useDate = hasDate || (!hasDate && !hasTime);
  const useTime = hasTime || (!hasDate && !hasTime);

  let datePart: string | undefined;
  let timePart: string | undefined;

  if (useDate) {
    datePart =
      buildConfiguredDateString(
        parsed,
        locale,
        timezone,
        activeConfig.dateFormat
      ) ?? undefined;

    if (!datePart) {
      const dateIntlOptions: Intl.DateTimeFormatOptions = intlOptions.dateStyle
        ? {
            timeZone: timezone,
            dateStyle: intlOptions.dateStyle,
          }
        : {
            timeZone: timezone,
            weekday: intlOptions.weekday,
            era: intlOptions.era,
            year: intlOptions.year ?? "numeric",
            month: intlOptions.month ?? "short",
            day: intlOptions.day ?? "numeric",
          };

      datePart = new Intl.DateTimeFormat(locale, {
        ...dateIntlOptions,
      }).format(parsed);
    }
  }

  if (useTime) {
    timePart = buildConfiguredTimeString(
      parsed,
      locale,
      timezone,
      {
        ...intlOptions,
        hour: intlOptions.hour ?? "2-digit",
        minute: intlOptions.minute ?? "2-digit",
      },
      activeConfig.timeFormat
    );
  }

  const formatted =
    datePart && timePart
      ? `${datePart} ${timePart}`
      : (datePart ?? timePart ?? fallback);

  debugTimezone("formatted", {
    raw: value instanceof Date ? value.toISOString() : String(value),
    timezone,
    timezoneSource: configuredTimezone ? "settings" : "browser-local",
    locale,
    dateFormat: activeConfig.dateFormat,
    timeFormat: activeConfig.timeFormat,
    output: formatted,
  });

  return formatted;
}

export function formatGlobalDateOnly(
  value: string | number | Date | null | undefined,
  fallback: string = "N/A"
): string {
  return formatGlobalDateTime(
    value,
    {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: undefined,
      minute: undefined,
      second: undefined,
    },
    fallback
  );
}

/**
 * Formats a date string or Date object into a human-readable format with time.
 */
export function formatDateTime(
  dateValue?: string | number | Date,
  options?: Intl.DateTimeFormatOptions
): string {
  return formatGlobalDateTime(
    dateValue,
    {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      ...options,
    },
    "N/A"
  );
}

/**
 * Formats a date string or Date object into a human-readable format without time.
 */
export function formatDateOnly(dateValue?: string | number | Date): string {
  return formatDateTime(dateValue, {
    hour: undefined,
    minute: undefined,
    second: undefined,
  });
}
