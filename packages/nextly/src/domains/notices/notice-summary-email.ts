/**
 * The summary email of a kind whose email is summed up: one email per person
 * and kind for each window that had new notices of it, an hour (`hourly`) or
 * a day (`daily`), listing the ones still to deal with when it goes. When the
 * window's job is queued, and what a window is: `notice-summary-queue`.
 *
 * The job names the window, not a notice, so it still goes when the notice
 * that queued it was erased since: it reads what the window holds when it
 * runs, a minute after the window ends so a notice recorded at its last
 * moment has committed. Of those, it leaves out what is read, marked Done or,
 * for an alert, fixed, and what the person may no longer be told, as their
 * Inbox would; with none left it sends nothing. Their Email setting for the
 * kind, their access and an active account are asked as it goes, as for a
 * single notice's email.
 *
 * Sent under a key of the person, the kind and the window's start, so the
 * window's summary goes once: a second job of the same window finds the key
 * already sent and sends nothing.
 *
 * @module domains/notices/notice-summary-email
 */
import { NextlyError } from "../../errors";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { getPublicOrigin } from "../../shared/lib/get-base-url";
import { QUEUED_EMAIL_MAX_ATTEMPTS } from "../email/queued-email-job";
import type { EmailSendOutcome } from "../email/services/send-failures";
import { escapeHtml } from "../email/services/template-engine";
import { defineJob, type JobDefinition } from "../jobs/job-registry";

import {
  activeAddress,
  attemptFailure,
  reportNoticeEmailFailure,
  type NoticeEmailDeps,
  type NoticeEmailMessage,
} from "./notice-email";
import { registeredNoticeKind, type NoticeKind } from "./notice-kinds";
import {
  NOTICE_SUMMARY_EMAIL_JOB,
  summaryJobInput,
  summaryTiming,
  type NoticeSummaryJobInput,
} from "./notice-summary-queue";
import {
  NoticesService,
  kindVisibleTo,
  type NoticesDb,
  type StoredNotice,
} from "./notices-service";

/** The most notices a summary names; the rest are counted. */
const NOTICE_SUMMARY_LISTED_MAX = 20;

/** The most notices a summary reads for one window: a bound on one job's work. */
const NOTICE_SUMMARY_READ_MAX = 500;

/** The key a window's summary is sent under: the same for every job of the window. */
function noticeSummaryKey(input: NoticeSummaryJobInput): string {
  return `notice-summary:${input.userId}:${input.kind}:${input.windowStart}`;
}

/** The job, registered with core's other jobs. */
export function createNoticeSummaryEmailJob(
  deps: () => NoticeEmailDeps
): JobDefinition<NoticeSummaryJobInput> {
  return defineJob<NoticeSummaryJobInput>({
    slug: NOTICE_SUMMARY_EMAIL_JOB,
    // As many attempts as core's queued email makes.
    retry: { maxAttempts: QUEUED_EMAIL_MAX_ATTEMPTS },
    handler: async (stored, context) => {
      // A row's input is whatever was stored: one that names no window has
      // nothing to send.
      const parsed = summaryJobInput.safeParse(stored);
      if (!parsed.success) return;
      const input = parsed.data;
      const failure = await attemptFailure(() =>
        sendNoticeSummary(deps(), input)
      );
      if (failure === undefined) return;
      // The last attempt is logged and ends the job rather than failing it:
      // a failed job raises a "Background job failed" alert, whose own email
      // is a summary sent by this job, so while the provider is down each
      // hour's failures would queue the next hour's, failing the same way.
      const last = context.attempt >= QUEUED_EMAIL_MAX_ATTEMPTS;
      reportNoticeEmailFailure(
        "summary",
        {
          userId: input.userId,
          noticeKind: input.kind,
          window: input.windowStart,
        },
        last ? { ...failure, retryable: false } : failure
      );
    },
  });
}

/**
 * Send a window's summary, or nothing: the site sends no email, the kind is
 * not registered or no longer summed up, its person may no longer see it, has
 * turned its email off, is deactivated or has no address, or nothing in the
 * window is left to tell them. Asked afresh on every call.
 *
 * @returns the send's outcome, or `null` when nothing was sent
 */
async function sendNoticeSummary(
  deps: NoticeEmailDeps,
  input: NoticeSummaryJobInput
): Promise<EmailSendOutcome | null> {
  const { db, email: sender } = deps;
  if (sender === null || !(await sender.isConfigured())) return null;
  const kind = registeredNoticeKind(input.kind);
  if (kind === undefined || summaryTiming(kind) === null) return null;
  // The same questions a single notice's email asks: the kind's audience and
  // `visible`, then the person's own Email setting, as it goes.
  if (!(await kindVisibleTo(kind, input.userId))) return null;
  const service = new NoticesService({ db });
  if (!(await service.emailWanted(input.userId, kind))) return null;
  const { items, capped } = await toldItems(db, kind, input);
  if (items.length === 0) return null;
  const to = await activeAddress(db, input.userId);
  if (to === null) return null;
  const message = summaryMessage(kind, input, items, capped);
  try {
    return await sender.send({
      to,
      subject: message.subject,
      html: message.html,
      plainText: message.plainText,
      person: { kind: "staff", id: input.userId },
      idempotencyKey: noticeSummaryKey(input),
    });
  } catch (error) {
    // Another job of this window sent its summary first, of what the window
    // held then: the window's summary has gone, and this one is not sent.
    if (keyAlreadyUsed(error)) return null;
    throw error;
  }
}

/** Whether a send was refused because its key already sent a different message. */
function keyAlreadyUsed(error: unknown): boolean {
  return (
    error instanceof NextlyError &&
    error.code === "CONFLICT" &&
    error.logContext?.reason === "idempotency-key-reused"
  );
}

/** One notice a summary names: its title, and its page where it has one. */
interface SummaryItem {
  title: string;
  url: string | null;
}

/**
 * The window's notices still to tell the person about, oldest first: not
 * read, not marked Done, not fixed, and each one their Inbox would show them
 * as it stands, with what it says as the Inbox would say it.
 */
async function toldItems(
  db: NoticesDb,
  kind: NoticeKind<unknown>,
  input: NoticeSummaryJobInput
): Promise<{ items: SummaryItem[]; capped: boolean }> {
  const rows = await db.select<StoredNotice>(NOTICES_TABLE, {
    columns: ["id", "userId", "kind", "subjectId", "data"],
    where: {
      and: [
        { column: "userId", op: "=", value: input.userId },
        { column: "kind", op: "=", value: input.kind },
        { column: "updatedAt", op: ">=", value: new Date(input.windowStart) },
        { column: "updatedAt", op: "<", value: new Date(input.windowEnd) },
        { column: "readAt", op: "IS NULL" },
        { column: "doneAt", op: "IS NULL" },
        { column: "resolvedAt", op: "IS NULL" },
      ],
    },
    orderBy: [
      { column: "updatedAt", direction: "asc" },
      { column: "id", direction: "asc" },
    ],
    limit: NOTICE_SUMMARY_READ_MAX,
  });
  const parsed = rows.flatMap(row => {
    const data = kind.data.safeParse(row.data);
    return data.success ? [{ row, data: data.data }] : [];
  });
  const links =
    kind.link === undefined
      ? null
      : await kind.link([...new Set(parsed.map(each => each.row.subjectId))]);
  const shown =
    kind.readable === undefined
      ? null
      : await kind.readable(
          input.userId,
          parsed.map(each => ({
            id: each.row.id,
            subjectId: each.row.subjectId,
            data: each.data,
          }))
        );
  const origin = getPublicOrigin();
  // A window that held more than one job reads is counted as at least that many.
  const capped = rows.length >= NOTICE_SUMMARY_READ_MAX;
  const items = parsed.flatMap(({ row, data }) => {
    const path = links === null ? null : (links.get(row.subjectId) ?? null);
    const subjectGone = links !== null && path === null;
    // A notice the person may not read, or whose subject is gone where the
    // kind judges readers, is left out, as a single notice's email is.
    if (shown !== null && (subjectGone || !shown.has(row.id))) return [];
    const told = shown?.get(row.id) ?? data;
    const text = kind.render(told, { subjectGone });
    const url = path === null || origin === null ? null : `${origin}${path}`;
    return [{ title: text.title, url }];
  });
  return { items, capped };
}

/** The Inbox, where every notice a summary counts is. */
const INBOX_PATH = "/admin/inbox";

/**
 * The summary's words: how many are new in the window and of what, then up
 * to {@link NOTICE_SUMMARY_LISTED_MAX} of them by title, each linked where it
 * has a page, how many more there are, and a link to the Inbox.
 */
function summaryMessage(
  kind: NoticeKind<unknown>,
  input: NoticeSummaryJobInput,
  items: readonly SummaryItem[],
  /** More notices were in the window than one summary reads. */
  capped: boolean
): NoticeEmailMessage {
  // The window by its own times, not "the last hour": the job may run well
  // after its hour, when scheduled work runs late or an attempt is retried.
  const when =
    input.zone === null
      ? `between ${utcClock(input.windowStart)} and ${utcClock(input.windowEnd)} UTC`
      : `on ${dayWords(input.windowStart, input.zone)}${input.utcFallback ? " (UTC)" : ""}`;
  // One line: a label carrying a line break must not become a second header.
  const count = `${items.length}${capped ? "+" : ""}`;
  const subject = `${kind.label}: ${count} new ${when}`
    .replace(/\s+/g, " ")
    .trim();
  const listed = items.slice(0, NOTICE_SUMMARY_LISTED_MAX);
  const more = items.length - listed.length;
  const origin = getPublicOrigin();
  const inbox = origin === null ? null : `${origin}${INBOX_PATH}`;
  const moreLine =
    more > 0 ? `And ${more}${capped ? "+" : ""} more in your Inbox.` : null;
  const html = [
    `<p>${escapeHtml(subject)}</p>`,
    "<ul>",
    ...listed.map(item =>
      item.url === null
        ? `<li>${escapeHtml(item.title)}</li>`
        : `<li><a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a></li>`
    ),
    "</ul>",
    ...(moreLine === null ? [] : [`<p>${escapeHtml(moreLine)}</p>`]),
    ...(inbox === null
      ? []
      : [`<p><a href="${escapeHtml(inbox)}">Open your Inbox</a></p>`]),
  ].join("\n");
  const plainText = [
    subject,
    listed
      .map(item =>
        item.url === null ? `- ${item.title}` : `- ${item.title}: ${item.url}`
      )
      .join("\n"),
    ...(moreLine === null ? [] : [moreLine]),
    ...(inbox === null ? [] : [`Open your Inbox: ${inbox}`]),
  ].join("\n\n");
  return { subject, html, plainText };
}

/** An instant's UTC clock time, such as "10:00". */
function utcClock(iso: string): string {
  return new Date(iso).toISOString().slice(11, 16);
}

/** A day's date in words, as its zone reads it, such as "December 10". */
function dayWords(windowStart: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "long",
    day: "numeric",
  }).format(new Date(windowStart));
}
