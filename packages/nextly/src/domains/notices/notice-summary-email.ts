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
 * Sent under a key of the person, the kind, the window's start and a digest
 * of the message itself. A second job of the same window that would send the
 * same message finds the key already sent and sends nothing; a message that
 * changed since a failed attempt, an item read or fixed in between, goes
 * under its own key, so a failed attempt never keeps the window's summary
 * from going. Two jobs of one window that see different notices can each send.
 *
 * @module domains/notices/notice-summary-email
 */
import { createHash } from "node:crypto";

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

/**
 * The kind whose alert a failed summary job raises: a job that fails for good
 * is reported as a "Background job failed" alert. Named here rather than
 * imported from the jobs area, which reaches this module; a test holds it to
 * that kind's key.
 */
export const JOB_FAILED_KIND = "jobs.failed";

/**
 * The key a window's summary is sent under: the person, the kind and the
 * window's start, then a digest of the message and its address, so a repeat
 * of the same message is the same send and a changed one, or one to an
 * address changed since a failed attempt, is a send of its own.
 */
function noticeSummaryKey(
  input: NoticeSummaryJobInput,
  to: string,
  message: NoticeEmailMessage
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([to, message.subject, message.html, message.plainText])
    )
    .digest("hex")
    .slice(0, 16);
  return `notice-summary:${input.userId}:${input.kind}:${input.windowStart}:${digest}`;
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
      // The failed-job alert's own summary ends its last attempt with a log
      // rather than failing: a failed job raises that alert, whose email is
      // this summary, so while the provider is down each hour's failures
      // would queue the next hour's, failing the same way. Every other
      // summary fails as any job does, and its failure is alerted.
      const last =
        input.kind === JOB_FAILED_KIND &&
        context.attempt >= QUEUED_EMAIL_MAX_ATTEMPTS;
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
 * Send a window's summary, or nothing: the site sends no email, the kind may
 * no longer be summed up for this person ({@link summedKindFor}), they are
 * deactivated or have no address, or nothing in the window is left to tell
 * them. Asked afresh on every call.
 *
 * @returns the send's outcome, or `null` when nothing was sent
 */
async function sendNoticeSummary(
  deps: NoticeEmailDeps,
  input: NoticeSummaryJobInput
): Promise<EmailSendOutcome | null> {
  const { db, email: sender } = deps;
  if (sender === null || !(await sender.isConfigured())) return null;
  const kind = await summedKindFor(db, input);
  if (kind === null) return null;
  const { items, capped } = await toldItems(db, kind, input);
  if (items.length === 0) return null;
  const to = await activeAddress(db, input.userId);
  if (to === null) return null;
  const message = summaryMessage(kind, input, items, capped);
  return sender.send({
    to,
    subject: message.subject,
    html: message.html,
    plainText: message.plainText,
    person: { kind: "staff", id: input.userId },
    idempotencyKey: noticeSummaryKey(input, to, message),
  });
}

/**
 * The summary's kind, while it is still summed up and its person may be sent
 * it: the same questions a single notice's email asks, the kind's audience
 * and `visible`, then the person's own Email setting. For an alert, their
 * open alerts are first settled as a read of their Inbox settles them, so an
 * alert whose problem is over, by a path that did not say so, is not told.
 */
async function summedKindFor(
  db: NoticesDb,
  input: NoticeSummaryJobInput
): Promise<NoticeKind<unknown> | null> {
  const kind = registeredNoticeKind(input.kind);
  if (kind === undefined || summaryTiming(kind) === null) return null;
  if (!(await kindVisibleTo(kind, input.userId))) return null;
  const service = new NoticesService({ db });
  if (!(await service.emailWanted(input.userId, kind))) return null;
  if (kind.intent === "operational") {
    await service.settleAlertsOf(input.userId);
  }
  return kind;
}

/** One notice a summary names: its title, and its page where it has one. */
interface SummaryItem {
  title: string;
  url: string | null;
}

/** One stored notice of the window, with its snapshot as its kind reads it. */
interface WindowNotice {
  row: StoredNotice;
  data: unknown;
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
  const rows = await windowRows(db, input);
  const notices = rows.flatMap(row => {
    const data = kind.data.safeParse(row.data);
    return data.success ? [{ row, data: data.data }] : [];
  });
  const links =
    kind.link === undefined
      ? null
      : await kind.link([...new Set(notices.map(each => each.row.subjectId))]);
  const shown = await shownToPerson(kind, input.userId, notices);
  const origin = getPublicOrigin();
  const items = notices.flatMap(notice => {
    const item = summaryItem(kind, notice, { links, shown, origin });
    return item === null ? [] : [item];
  });
  // A window that held more than one job reads is counted as at least that many.
  return { items, capped: rows.length >= NOTICE_SUMMARY_READ_MAX };
}

/** What every notice of one summary is judged and linked against. */
interface SummaryContext {
  /** Each subject's page, or `null` for a kind without links. */
  links: ReadonlyMap<string, string> | null;
  /** What the person may be told, or `null` for a kind that doesn't judge. */
  shown: ReadonlyMap<string, unknown> | null;
  origin: string | null;
}

/**
 * One notice as the summary lists it, or `null` where it is left out: one
 * the person may not read, or whose subject is gone where the kind judges
 * readers, as a single notice's email leaves it out.
 */
function summaryItem(
  kind: NoticeKind<unknown>,
  { row, data }: WindowNotice,
  { links, shown, origin }: SummaryContext
): SummaryItem | null {
  const path = links?.get(row.subjectId) ?? null;
  const subjectGone = links !== null && path === null;
  if (shown !== null && (subjectGone || !shown.has(row.id))) return null;
  const text = kind.render(shown?.get(row.id) ?? data, { subjectGone });
  return { title: text.title, url: pageUrl(origin, path) };
}

/** A page's full address, or `null` without a page or a public origin. */
function pageUrl(origin: string | null, path: string | null): string | null {
  return path === null || origin === null ? null : `${origin}${path}`;
}

/** The window's notices of this person and kind not yet dealt with, oldest first. */
function windowRows(
  db: NoticesDb,
  input: NoticeSummaryJobInput
): Promise<StoredNotice[]> {
  return db.select<StoredNotice>(NOTICES_TABLE, {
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
}

/**
 * Of these notices, the ones the person may be told about and what each may
 * say, for a kind that judges its readers; `null` for a kind that doesn't.
 */
function shownToPerson(
  kind: NoticeKind<unknown>,
  userId: string,
  notices: readonly WindowNotice[]
): Promise<ReadonlyMap<string, unknown>> | null {
  if (kind.readable === undefined) return null;
  return kind.readable(
    userId,
    notices.map(each => ({
      id: each.row.id,
      subjectId: each.row.subjectId,
      data: each.data,
    }))
  );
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
  const plus = capped ? "+" : "";
  // One line: a label carrying a line break must not become a second header.
  const subject =
    `${kind.label}: ${items.length}${plus} new ${windowWords(input)}`
      .replace(/\s+/g, " ")
      .trim();
  const listed = items.slice(0, NOTICE_SUMMARY_LISTED_MAX);
  const more = items.length - listed.length;
  const lines: SummaryLines = {
    subject,
    listed,
    more: more > 0 ? `And ${more}${plus} more in your Inbox.` : null,
    inbox: inboxUrl(),
  };
  return { subject, html: summaryHtml(lines), plainText: summaryText(lines) };
}

/** What a summary says, before it is written as HTML or as plain text. */
interface SummaryLines {
  subject: string;
  listed: readonly SummaryItem[];
  more: string | null;
  inbox: string | null;
}

/**
 * The window by its own times, not "the last hour": the job may run well
 * after its hour, when scheduled work runs late or an attempt is retried.
 */
function windowWords(input: NoticeSummaryJobInput): string {
  if (input.zone === null) {
    return `between ${utcClock(input.windowStart)} and ${utcClock(input.windowEnd)} UTC`;
  }
  return `on ${dayWords(input.windowStart, input.zone)}${input.utcFallback ? " (UTC)" : ""}`;
}

/** The Inbox's address, or `null` where no public origin is set. */
function inboxUrl(): string | null {
  return pageUrl(getPublicOrigin(), INBOX_PATH);
}

/** The summary as HTML. */
function summaryHtml(lines: SummaryLines): string {
  return [
    `<p>${escapeHtml(lines.subject)}</p>`,
    "<ul>",
    ...lines.listed.map(item =>
      item.url === null
        ? `<li>${escapeHtml(item.title)}</li>`
        : `<li><a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a></li>`
    ),
    "</ul>",
    ...(lines.more === null ? [] : [`<p>${escapeHtml(lines.more)}</p>`]),
    ...(lines.inbox === null
      ? []
      : [`<p><a href="${escapeHtml(lines.inbox)}">Open your Inbox</a></p>`]),
  ].join("\n");
}

/** The summary as plain text. */
function summaryText(lines: SummaryLines): string {
  return [
    lines.subject,
    lines.listed
      .map(item =>
        item.url === null ? `- ${item.title}` : `- ${item.title}: ${item.url}`
      )
      .join("\n"),
    ...(lines.more === null ? [] : [lines.more]),
    ...(lines.inbox === null ? [] : [`Open your Inbox: ${lines.inbox}`]),
  ].join("\n\n");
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
