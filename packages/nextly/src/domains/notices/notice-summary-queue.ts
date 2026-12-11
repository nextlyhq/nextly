/**
 * When a summed-up kind's email goes: the fixed window a notice falls in, and
 * the window's summary job, queued as the notice is recorded.
 *
 * The window is fixed, so it can be named without stored state: a clock hour
 * in UTC, or a day in the site's time zone (UTC where none is set), each from
 * its first instant. A notice is in the window it was last reported anew in:
 * when it was recorded, or a later repeat that reported it again, unread and
 * open once more; a quiet repeat, which only rewrites what it says, keeps it
 * where it was. That is the notice's update time, which marking it read, Done
 * or unread does not move.
 *
 * The notices service queues the window's job as it records a notice, or
 * records a repeat that reports it anew, in the notice's own transaction. An hourly notice queues none when an earlier
 * notice of the same person and kind is already in its hour: that one queued
 * the hour's job, in its own transaction. Earlier is by id, which is
 * time-ordered and compares the same on every dialect, where stored times
 * differ in precision. The earliest notice of an hour sees none before it and
 * always queues, so an hour with notices always has a job; two recorded at
 * once may both queue, and a burst of failures queues about one job per
 * person, kind and hour. A daily notice always queues its own day's job: its
 * day depends on the site's time zone as it was recorded, and an earlier
 * notice recorded under another zone may have queued a different day's, which
 * would leave this one in no summary. The jobs of one window that would send
 * the same message send it once between them, under one key
 * (`notice-summary-email`).
 *
 * The site's zone is read through the notice's transaction, not the pool: a
 * pool whose one connection the transaction holds would wait for it forever.
 *
 * Kept apart from the summary's send, which reads through the notices
 * service: the service queues through this module, and this module needs
 * nothing of the service but its writer's type.
 *
 * @module domains/notices/notice-summary-queue
 */
import { z } from "zod";

import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { enqueueInTransaction } from "../jobs/jobs-repository";
import { isKnownTimeZone, zonedDay } from "../releases/release-calendar";

import { noticeEmailTiming, type NoticeKind } from "./notice-kinds";
import type { NoticesWriter } from "./notices-service";

/** The job that sends summaries, for every kind whose email is summed up. */
export const NOTICE_SUMMARY_EMAIL_JOB = "notices:summary-email";

/** How long after its window ends a summary goes: a notice recorded at the last moment has committed by then. */
export const NOTICE_SUMMARY_SEND_DELAY_MS = 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

/** The timings whose email is a summary. */
export type SummaryTiming = "hourly" | "daily";

/** The window a summary covers, from its first instant up to, not including, its end. */
export interface NoticeSummaryWindow {
  start: Date;
  end: Date;
  /**
   * The zone its day is read in, for a daily window; `null` for an hourly
   * one, whose clock hour is UTC's.
   */
  zone: string | null;
  /** A daily window read in UTC because the site names no time zone it can use. */
  utcFallback: boolean;
}

/** What a summary's job is given: the window it covers, for one person and kind. */
export const summaryJobInput = z.object({
  userId: z.string().min(1),
  kind: z.string().min(1),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  zone: z.string().nullable(),
  utcFallback: z.boolean(),
});

/** What a summary's job is given. */
export type NoticeSummaryJobInput = z.infer<typeof summaryJobInput>;

/** Whether a kind's email is summed up, and how often. */
export function summaryTiming(
  kind: Pick<NoticeKind<unknown>, "channels">
): SummaryTiming | null {
  const timing = noticeEmailTiming(kind);
  return timing === "hourly" || timing === "daily" ? timing : null;
}

/**
 * The window an instant falls in: its clock hour in UTC, or its day in
 * `zone`, read in UTC where `zone` is not one the site can use. A day runs
 * from the zone's first instant of its date to the first of the next, so a
 * day its clocks move in is 23 or 25 hours long and still one window.
 */
export function noticeSummaryWindow(
  timing: SummaryTiming,
  at: Date,
  zone: string | null
): NoticeSummaryWindow {
  if (timing === "hourly") {
    const start = Math.floor(at.getTime() / HOUR_MS) * HOUR_MS;
    return {
      start: new Date(start),
      end: new Date(start + HOUR_MS),
      zone: null,
      utcFallback: false,
    };
  }
  const usable = zone !== null && isKnownTimeZone(zone);
  const read = usable ? zone : "UTC";
  const day = zonedDay({ date: dateIn(read, at), timezone: read });
  return { start: day.start, end: day.end, zone: read, utcFallback: !usable };
}

/** The date an instant falls on in `zone`, written `YYYY-MM-DD`. */
function dateIn(zone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find(each => each.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The table the general settings keep the site's time zone in, one row. */
const SITE_SETTINGS_TABLE = "site_settings";

/**
 * The site's time zone as the general settings hold it, read on `tx`: the
 * same row and column the settings service reads, asked here on the notice's
 * own transaction, never through the pool. `null` when none is set.
 */
async function siteZoneOn(
  tx: Pick<NoticesWriter, "select">
): Promise<string | null> {
  const [row] = await tx.select<{ timezone: unknown }>(SITE_SETTINGS_TABLE, {
    columns: ["timezone"],
    limit: 1,
  });
  return typeof row?.timezone === "string" && row.timezone !== ""
    ? row.timezone
    : null;
}

/**
 * Queue the summary of the window a newly recorded notice is in, in the
 * notice's own transaction: for an hourly notice, unless an earlier notice of
 * the same person and kind in that hour queued it already. A kind whose email
 * is not summed up, or is never sent, queues nothing.
 */
export async function queueNoticeSummary(
  tx: Pick<NoticesWriter, "select" | "insert">,
  notice: {
    kind: Pick<NoticeKind<unknown>, "key" | "channels">;
    userId: string;
    id: string;
    recordedAt: Date;
  }
): Promise<void> {
  const timing = summaryTiming(notice.kind);
  if (timing === null) return;
  const zone = timing === "daily" ? await siteZoneOn(tx) : null;
  const window = noticeSummaryWindow(timing, notice.recordedAt, zone);
  if (timing === "hourly" && (await earlierInHour(tx, notice, window))) return;
  const input: NoticeSummaryJobInput = {
    userId: notice.userId,
    kind: notice.kind.key,
    windowStart: window.start.toISOString(),
    windowEnd: window.end.toISOString(),
    zone: window.zone,
    utcFallback: window.utcFallback,
  };
  await enqueueInTransaction(tx, {
    slug: NOTICE_SUMMARY_EMAIL_JOB,
    input,
    runAt: new Date(window.end.getTime() + NOTICE_SUMMARY_SEND_DELAY_MS),
    // The summary names its person itself; the job acts as nobody.
    runAsUserId: null,
    now: notice.recordedAt,
  });
}

/**
 * Whether an earlier notice of this person and kind was first recorded in
 * this hour: every such notice queued the hour's job as it was recorded. A
 * notice that came into the hour another way, brought back from Done, queued
 * nothing, so it is not counted; one reported anew queued its own job.
 */
async function earlierInHour(
  tx: Pick<NoticesWriter, "select">,
  notice: {
    kind: Pick<NoticeKind<unknown>, "key">;
    userId: string;
    id: string;
  },
  window: NoticeSummaryWindow
): Promise<boolean> {
  const [earlier] = await tx.select<{ id: string }>(NOTICES_TABLE, {
    columns: ["id"],
    where: {
      and: [
        { column: "userId", op: "=", value: notice.userId },
        { column: "kind", op: "=", value: notice.kind.key },
        { column: "createdAt", op: ">=", value: window.start },
        { column: "createdAt", op: "<", value: window.end },
        { column: "id", op: "<", value: notice.id },
      ],
    },
    limit: 1,
  });
  return earlier !== undefined;
}
