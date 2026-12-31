/**
 * "Email isn't sending": the one rule for whether the site's email is going
 * out, the alert it raises, and the Needs attention item that counts it.
 *
 * ## The rule
 *
 * Queued email raises an outage. Email is not sending while any of these
 * holds:
 *
 * - **sending keeps failing**: the newest attempt across the queue that the
 *   provider failed ({@link failureIsTheProviders}) came after the newest
 *   email that was sent. A provider that refuses every email (a wrong
 *   key, a sender it will not take) fails each one for good at once, so this
 *   holds whether or not anything is still waiting;
 * - **emails are stuck**: at least one queued email is more than
 *   `LATE_QUEUED_EMAIL_MS` (15 minutes) past due, the queued email warning's
 *   own threshold, while scheduled work is not reported stopped: the queue
 *   is behind, or its trigger is not running where the scheduled work rule
 *   says nothing (under `next dev`, or on a new site in its first hour);
 * - **in production, no provider is delivering**: an email was written to the
 *   server log by the log provider, which a send falls back to when no
 *   provider is set up, after the newest email that reached someone. In
 *   development the log provider is the intended setup and counts as sent,
 *   and so it does on a site whose environment is not production: a local or
 *   staging site writes email to the log by its rule, and a staging site
 *   (which runs in production mode) may have done so before its catch-all
 *   address was set.
 *
 * Emails that are only stuck while scheduled work is reported late or not
 * running (`readScheduledWorkState`, the one rule System health and its
 * Inbox alert ask) are that alert's: it says how many emails wait on the
 * stopped queue, so one cause gives one alert. With nothing else wrong (no
 * provider failure since the newest send, nothing sent only to the log),
 * email is not reported as not sending then, and an outage the alert
 * already reports is handed over: marked fixed, since all it still shows
 * is the stopped queue. Once scheduled work runs again and an email still
 * waits past its time, that is a new outage, dated after the hand-over.
 *
 * A site with no provider set up, or whose provider cannot be built here,
 * has no separate condition: a send that names no provider then falls back
 * to the log provider (`EmailService.resolveProviderForSend`), which the
 * third condition reports in production.
 *
 * "Sent" means it reached someone: a queued email that went to at least one
 * recipient, or any delivery the provider accepted, queued or sent directly
 * (`nextly.email.send`, a provider's test), as the delivery log records it.
 * Direct sends never raise an outage, since nothing of theirs waits to be
 * retried; they end one. With the delivery log turned off
 * (`email.retention.maxAgeMs: 0`) they leave no record, and only a queued
 * email ends an outage.
 *
 * An outage the alert reports goes on until an email reaches someone after
 * it began and no email waits past its time, whatever becomes of the emails
 * that showed it: cancelled, pruned with the queue's settled emails after
 * seven days, or being tried again. The one exception is the hand-over to
 * the scheduled work alert, above.
 *
 * The emails it counts are those not sent since the outage began: the ones
 * waiting or being sent, and the ones that failed (or, in production, went
 * only to the log) after the newest email that was sent. The alert, the
 * Needs attention item and the check that fixes the alert all ask
 * {@link readEmailSending}, so they never disagree.
 *
 * ## The alert
 *
 * One open alert per outage, about the subject {@link EMAIL_SENDING_SUBJECT},
 * a system alert: for everyone who receives system alerts and may open the
 * email settings it links to (`notices/system-alerts`; super admins by
 * default). Its
 * occurrence is when the outage began, read back from the open alert on each
 * later check, so a check repeats the same alert: a person given the
 * permission since gets it, and those who have it are left alone. The count
 * it shows is banded (fewer than 10, 10 or more, 100 or more), so it is shown
 * again, unread, only when the count crosses a band, not with every new
 * email. It is never emailed, since the email would not arrive, and it stays
 * in the app for everyone it reaches. Once email sends again the check marks
 * it fixed, and so does any read of the person's alerts (`resolve`), so it
 * closes even when nothing else runs the check (after a provider's test,
 * say).
 *
 * ## When it is checked
 *
 * At boot (with the check of the providers this install cannot run), after
 * each queued email's attempt, its first one included, and on every jobs run
 * ({@link createEmailSendingCheckJob}).
 * Needs attention reads the same rule (`email-sending-attention`).
 *
 * @module domains/email/email-not-sending
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
} from "drizzle-orm";
import { z } from "zod";

import { loadedDialect } from "../../database/dialect-tables";
import { container } from "../../di/container";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { isProductionRuntime } from "../../shared/builder-refusal";
import type { Logger } from "../../shared/types";
import { defineJob, type JobDefinition } from "../jobs/job-registry";
import { defineNoticeKind, type NoticeAudience } from "../notices/notice-kinds";
import type { NoticesService } from "../notices/notices-service";
import { SYSTEM_ALERTS_AUDIENCE } from "../notices/system-alerts";
import { warnQuietly } from "../retention/safe-log";

import { deliveriesTableFor } from "./deliveries-table";
import {
  queuedEmailLateBy,
  readLateQueuedEmails,
} from "./queued-email-warning";
import { LOG_PROVIDER_TYPE } from "./services/providers/log-provider";

/** What the alert is about: the site's email as a whole. */
const EMAIL_SENDING_SUBJECT = "email-sending";

/**
 * Who sees the Needs attention item: everyone who may change the email
 * settings, super admins included (`hasPermission` answers yes for them). The
 * alert itself is a system alert, addressed to `receive-system-alerts`.
 */
export const EMAIL_SENDING_AUDIENCE: NoticeAudience = {
  action: "update",
  resource: "email-providers",
};

/**
 * The permission that opens the email settings the alert links to
 * (Settings › Email › Sending), as its route asks it
 * (`SYSTEM_READ_POLICY.emailProviders.read`): what the alert's holders must
 * also hold.
 */
const EMAIL_SETTINGS_SCREEN: NoticeAudience = {
  action: "read",
  resource: "email-providers",
};

/** The most unsent emails counted; past it the count reads "100 or more". */
export const UNSENT_EMAILS_COUNTED = 100;

/** Where the email settings are in the admin. */
const EMAIL_SETTINGS_PATH = "/admin/settings/email/sending";

/** Whether the site's email is going out, and how many emails are not. */
export interface EmailSendingState {
  /** True while the rule above holds. */
  notSending: boolean;
  /**
   * Emails not sent since the outage began, up to one past
   * {@link UNSENT_EMAILS_COUNTED}: a count above it means more than it.
   */
  unsent: number;
  /**
   * When the outage began, in ms: its first failure, or in production its
   * first email sent only to the log, after the newest email that reached
   * someone; for emails that are only stuck, when the first of them became
   * late (15 minutes past due). `null` while email is going out.
   */
  startedAt: number | null;
}

/** What the rule reads: the database the queue is in. */
export interface EmailSendingDeps {
  adapter: DrizzleAdapter;
  /**
   * How far the rule reads failed attempts since the newest send: so many
   * pages of so many rows. {@link FAILURE_SCAN} unless given; a test makes
   * it small to reach the bound without thousands of rows.
   */
  failureScan?: FailureScan;
}

/** How many failed attempts the rule judges at most: `pages` of `pageSize`. */
export interface FailureScan {
  pageSize: number;
  pages: number;
}

/** The select chain these reads make, in the form all three dialects share. */
interface SendingDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): {
        orderBy(...columns: unknown[]): {
          limit(rows: number): PromiseLike<Record<string, unknown>[]>;
        };
      };
    };
  };
}

/**
 * How many failed attempts are judged at a time, for whether the provider
 * failed, and how many pages at most: 2,000 failures since the newest send,
 * so a batch refused address by address never costs a check more than that.
 */
const FAILURE_SCAN: FailureScan = { pageSize: 200, pages: 10 };

/**
 * Refusals of the site's account rather than of one email: an HTTP 401 or
 * 403 (a wrong or revoked key, a sender the provider will not take), and the
 * SMTP replies for a login refused (530, 534, 535).
 */
const ACCOUNT_REFUSALS: ReadonlySet<number> = new Set([
  401, 403, 530, 534, 535,
]);

/**
 * Whether a queued email's stored failure is the provider's, so it counts
 * toward email not sending: one with no status or one a retry may fix (a
 * provider that cannot be reached, an HTTP 5xx), or a refusal of the
 * account. A permanent refusal of one email alone, such as an SMTP 550 for
 * an address that does not exist, a template that cannot be rendered, or a
 * fault of the site's own (a queued message it cannot open), says nothing
 * about the provider. Judged by status, which is what the queue
 * keeps: a provider that refuses its account with another status is read as
 * refusing the email.
 */
export function failureIsTheProviders(stored: unknown): boolean {
  let failure: unknown = stored;
  if (typeof stored === "string") {
    try {
      failure = JSON.parse(stored);
    } catch {
      // A failure that cannot be read is not known to be the email's.
      return true;
    }
  }
  if (typeof failure !== "object" || failure === null) return true;
  const { retryable, status, template, local } = failure as {
    retryable?: unknown;
    status?: unknown;
    template?: unknown;
    local?: unknown;
  };
  // The site's own fault, which a provider can't fix: a template that can't
  // be rendered, or a queued message that can't be opened.
  if (template === true || local === true) return false;
  if (retryable !== false || typeof status !== "number") return true;
  return ACCOUNT_REFUSALS.has(status);
}

/**
 * A stored instant read back as ms, or `null` for none: the queue keeps ms
 * as a number, and the delivery log a timestamp a driver hands back as a
 * date or as text.
 */
function instant(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Number(value);
  if (Number.isFinite(ms)) return ms;
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Whether the site's email is going out now: the one rule the alert, its fix
 * and Needs attention all ask.
 */
export async function readEmailSending(
  deps: EmailSendingDeps,
  now: Date = new Date()
): Promise<EmailSendingState> {
  return (await readOutage(deps, now)).state;
}

/** An outage the alert reports: its occurrence, and the band it last showed. */
interface ReportedOutage {
  /** The alert's occurrence: when the outage began, as an ISO string. */
  occurrence: string;
  /** The same instant in ms; `null` for one that cannot be read. */
  startedAt: number | null;
  band?: UnsentBand;
}

/** The rule's answer, with the alerts it was read against. */
interface OutageReading {
  state: EmailSendingState;
  /** The open alerts' outages, read before anything else. */
  reported: readonly ReportedOutage[];
  /** Of `reported`, the ones still going on: no email delivered since they began. */
  ongoing: readonly ReportedOutage[];
}

/**
 * Whether an outage the alert reports has ended: an email reached someone
 * at or after the moment it began, while no queued email was yet late.
 *
 * A delivery says the provider works, not that the jobs run: emails already
 * stuck behind a stopped trigger stay unsent whatever else goes out, so a
 * delivery made once the queue was stuck (`stuckByDelivery`: an email still
 * waiting was late by then) ends nothing. An email that became late only
 * after the delivery is a new problem, reported as an outage of its own. One
 * whose start cannot be read has ended once anything was delivered.
 */
function outageEnded(
  outage: ReportedOutage,
  newestDelivered: number | null,
  stuckByDelivery: boolean
): boolean {
  if (newestDelivered === null || stuckByDelivery) return false;
  return outage.startedAt === null || newestDelivered >= outage.startedAt;
}

/**
 * {@link readEmailSending}, with the open alerts it was decided against.
 *
 * The open alerts are read first, so a check that acts on this answer
 * touches only alerts that stood before it read the queue: one recorded by a
 * check running alongside is left for that check (`checkEmailSending`).
 *
 * The queue's own table says what is failing and what waits (it keeps a
 * settled email for seven days, which bounds these reads); an email that
 * reached someone, queued or sent directly, ends an outage once no email
 * waits past its time. An outage the alert reports stays until then,
 * whatever becomes of the emails that showed it: cancelled, pruned after
 * seven days, or with a retry in flight.
 */
async function readOutage(
  deps: EmailSendingDeps,
  now: Date
): Promise<OutageReading> {
  const reported = await openOutages(deps.adapter);
  const dialect = deps.adapter.getCapabilities().dialect;
  const queue = loadedDialect(dialect).tables.emailQueue;
  const db = deps.adapter.getDrizzle<SendingDb>();

  // In production an email the log provider took was written to the server
  // log and reached nobody: with no provider set up, every send goes there.
  // In development that is the intended setup, and it counts as sent; so it
  // is on a site whose environment is not production.
  const logReachesNobody =
    isProductionRuntime() && !(await notAProductionSite());
  // Never earlier than the newest alert fixed whose delivery has left the
  // log: a delivery that ended an outage may be pruned from the delivery log
  // before the queue forgets the failures it ended, and they would then read
  // as new.
  const delivered = await newestDelivered(deps.adapter, logReachesNobody);
  const newestSent = latest(
    delivered,
    await newestFixed(deps.adapter, delivered)
  );
  const sentState = eq(queue.state, "sent");

  const failedSince = await providerFailuresSince(
    deps.adapter,
    newestSent,
    deps.failureScan ?? FAILURE_SCAN
  );
  const keepsFailing = failedSince.length > 0;

  // Settled after the newest email that reached someone (every one, while
  // none ever did).
  const sinceNewestSent = (state: SQL | undefined) =>
    newestSent === null ? state : and(state, gt(queue.settledAt, newestSent));
  const loggedOnly = and(sentState, eq(queue.providerType, LOG_PROVIDER_TYPE));

  // In production, the first email sent only to the log since then, asked
  // directly so no number of other unsent emails hides it.
  const [firstLogged] = logReachesNobody
    ? await db
        .select({ at: queue.settledAt })
        .from(queue)
        .where(sinceNewestSent(loggedOnly))
        .orderBy(asc(queue.settledAt))
        .limit(1)
    : [];
  const loggedAt = instant(firstLogged?.at);

  const { stuck, lateSince, ongoing } = await readStuck(deps.adapter, now, {
    reported,
    newestSent,
    // Anything wrong besides a stopped queue keeps the outage this alert's.
    otherCause: keepsFailing || loggedAt !== null,
  });

  // Not sent since the outage began: still to go, failed, or, in production,
  // written to the log, after the newest email that was sent. Counted to one
  // past the cap.
  const unsentRows = await db
    .select({ state: queue.state })
    .from(queue)
    .where(
      or(
        inArray(queue.state, ["waiting", "sending"]),
        sinceNewestSent(eq(queue.state, "failed")),
        ...(logReachesNobody ? [sinceNewestSent(loggedOnly)] : [])
      )
    )
    .orderBy(asc(queue.createdAt))
    .limit(UNSENT_EMAILS_COUNTED + 1);
  const unsent = unsentRows.length;

  // A new outage is about emails: with none unsent there is nothing to
  // report. One already reported goes on until an email is delivered.
  const notSending =
    ongoing.length > 0 ||
    (unsent > 0 && (keepsFailing || stuck || loggedAt !== null));
  const reading = (startedAt: number | null): OutageReading => ({
    state: { notSending, unsent, startedAt },
    reported,
    ongoing,
  });
  if (!notSending) return reading(null);

  // The outage already reported keeps its start.
  const reportedStarts = ongoing.flatMap(outage =>
    outage.startedAt === null ? [] : [outage.startedAt]
  );
  if (reportedStarts.length > 0) return reading(Math.min(...reportedStarts));
  return reading(
    newOutageStart({ failedSince, loggedAt, lateSince, newestSent, now })
  );
}

/**
 * When a new outage began. Dated from what went wrong after the newest email
 * that reached someone, never from an older email still retrying, so an
 * outage after a fixed one is a new one. For emails that are only stuck,
 * when the first of them became late, so a delivery before then never reads
 * as its end; and never before just after the newest send, so emails stuck
 * through an outage handed over to the scheduled work alert are a new outage
 * once work runs again, never that fixed one's occurrence.
 */
function newOutageStart(seen: {
  failedSince: readonly number[];
  loggedAt: number | null;
  lateSince: number | null;
  newestSent: number | null;
  now: Date;
}): number {
  const wentWrong = [...seen.failedSince];
  if (seen.loggedAt !== null) wentWrong.push(seen.loggedAt);
  if (wentWrong.length > 0) return Math.min(...wentWrong);
  const becameLate = seen.lateSince ?? seen.now.getTime();
  if (seen.newestSent === null) return becameLate;
  return Math.max(becameLate, seen.newestSent + 1);
}

/** What {@link readStuck} finds. */
interface StuckReading {
  /** Emails late on a queue scheduled work is not reported to have stopped. */
  stuck: boolean;
  /** When the first late email became late, in ms; `null` while none is. */
  lateSince: number | null;
  /** Of the reported outages, the ones still going on. */
  ongoing: readonly ReportedOutage[];
}

/**
 * Whether emails are stuck, and which reported outages go on.
 *
 * A late email's job exists only while it waits: the queue's own rule. Late
 * emails on a queue scheduled work reports stopped are that alert's to tell
 * (it counts them), so they are not stuck here; and with no `otherCause`,
 * every outage already reported is handed over to it, so one cause has one
 * alert. Scheduled work is asked only while an email is late, when it can
 * matter.
 */
async function readStuck(
  adapter: DrizzleAdapter,
  now: Date,
  seen: {
    reported: readonly ReportedOutage[];
    newestSent: number | null;
    otherCause: boolean;
  }
): Promise<StuckReading> {
  const { late, lateSince } = await readLateQueuedEmails(adapter, now);
  if (late === 0) {
    // Nothing late: an outage ends with any delivery at or after its start.
    return {
      stuck: false,
      lateSince,
      ongoing: seen.reported.filter(
        outage => !outageEnded(outage, seen.newestSent, false)
      ),
    };
  }
  const queueStopped = await scheduledWorkStopped(adapter, now);
  if (queueStopped && !seen.otherCause) {
    return { stuck: false, lateSince, ongoing: [] };
  }
  // Asked only when it can matter: a delivery that might have ended an
  // outage while an email is late.
  const stuckByDelivery =
    seen.newestSent !== null && seen.reported.length > 0
      ? await queuedEmailLateBy(adapter, seen.newestSent)
      : false;
  return {
    stuck: !queueStopped,
    lateSince,
    ongoing: seen.reported.filter(
      outage => !outageEnded(outage, seen.newestSent, stuckByDelivery)
    ),
  };
}

/**
 * Whether scheduled work is reported late or not running now, by the one
 * rule System health and its Inbox alert ask. Loaded when asked, as the rule
 * brings the jobs and releases repositories with it. A read that fails is
 * not known to be stopped: the stuck emails are then this alert's, as they
 * would be with no scheduled work alert at all.
 */
async function scheduledWorkStopped(
  adapter: DrizzleAdapter,
  now: Date
): Promise<boolean> {
  try {
    const { readScheduledWorkState } = await import(
      "../health/read-scheduled-work-state"
    );
    return (await readScheduledWorkState(adapter, { now })).level !== "none";
  } catch {
    return false;
  }
}

/**
 * When the provider failed queued emails after `newestSent` (every failure,
 * while nothing was ever sent), for the first page that holds any: empty
 * while it has not.
 *
 * An attempt that failed leaves its failure on the row: retrying (waiting
 * with a failure) or failed for good. Only a failure of the provider counts,
 * judged here in code a page at a time, as the stored failure is JSON no
 * dialect filters alike. The rows are read oldest first from the newest
 * send, and paged until a provider failure turns up, so later refusals of
 * single emails never hide one: the earliest is the outage's start. At most
 * `scan.pages` pages are read, which bounds a check's cost; past them, a
 * provider failure behind that many single-email refusals since the newest
 * send isn't seen until a later one comes.
 */
async function providerFailuresSince(
  adapter: DrizzleAdapter,
  newestSent: number | null,
  scan: FailureScan
): Promise<number[]> {
  const queue = loadedDialect(adapter.getCapabilities().dialect).tables
    .emailQueue;
  const db = adapter.getDrizzle<SendingDb>();
  const after = newestSent ?? Number.NEGATIVE_INFINITY;
  // A row's last write is no earlier than its failure, so the rows written
  // after the newest send hold every failure since.
  const failing = and(
    isNotNull(queue.failure),
    inArray(queue.state, ["waiting", "failed"]),
    newestSent === null ? undefined : gt(queue.updatedAt, newestSent)
  );
  // Where the last page ended: its last row's write time (ms, as the queue
  // keeps it on every dialect) and id, which breaks ties between rows
  // written in the same ms.
  let cursor: { updatedAt: number; id: string } | undefined;
  for (let page = 0; page < scan.pages; page += 1) {
    const rows = await db
      .select({
        id: queue.id,
        state: queue.state,
        failure: queue.failure,
        jobId: queue.jobId,
        updatedAt: queue.updatedAt,
        settledAt: queue.settledAt,
      })
      .from(queue)
      .where(
        cursor === undefined
          ? failing
          : and(
              failing,
              or(
                gt(queue.updatedAt, cursor.updatedAt),
                and(
                  eq(queue.updatedAt, cursor.updatedAt),
                  gt(queue.id, cursor.id)
                )
              )
            )
      )
      .orderBy(asc(queue.updatedAt), asc(queue.id))
      .limit(scan.pageSize);
    const attempted = await jobsAttempted(
      adapter,
      rows.flatMap(row =>
        row.state === "waiting" && typeof row.jobId === "string"
          ? [row.jobId]
          : []
      )
    );
    // When each provider failure was the attempt's. A failed email settled
    // at its last attempt. A waiting one was last written by its attempt,
    // unless a person retried it since: Retry keeps the last failure and
    // moves the email to a new job, so its failure counts again only once
    // that job has tried. An email being tried again (`sending`) is not read:
    // its failure is no later than the attempt now running, which is all its
    // row says, so it could not tell an old failure from a new one. The
    // outage it showed is kept by its alert until an email is delivered.
    const failedAt = rows.flatMap(row => {
      if (!failureIsTheProviders(row.failure)) return [];
      const at =
        row.state === "failed"
          ? instant(row.settledAt)
          : typeof row.jobId === "string" && attempted.has(row.jobId)
            ? instant(row.updatedAt)
            : null;
      return at !== null && at > after ? [at] : [];
    });
    if (failedAt.length > 0) return failedAt;
    const last = rows.at(-1);
    if (rows.length < scan.pageSize || last === undefined) return [];
    const lastAt = instant(last.updatedAt);
    // A row whose write time cannot be read gives no place to go on from.
    if (lastAt === null || typeof last.id !== "string") return [];
    cursor = { updatedAt: lastAt, id: last.id };
  }
  // The bound reached with no failure of the provider among the rows read.
  return [];
}

/** The later of two instants, either of which may be missing. */
function latest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** How many of the newest alerts, one row a person, the floor is read from. */
const FIXED_READ = 200;

/**
 * A moment email was going out, from the "Email isn't sending" outages
 * marked fixed, in ms, or `null` while none has been.
 *
 * An outage is fixed only once it is over (an email delivered at or after it
 * began), never while it goes on, so its start is no later than a delivery.
 * When it was fixed is later than that delivery, and may be later than a
 * failure that has since opened a newer outage (the check that records the
 * new outage closes the old one), so it counts only up to just before the
 * next outage began. For each fixed outage the floor is the later of its
 * start and that; the rule reads nothing before it as news, even after the
 * delivery that ended an outage has left the delivery log. Its start is kept
 * to the ms on every dialect; when it was fixed, to the second on SQLite.
 *
 * Only an outage no logged delivery has followed counts (`delivered`, the
 * newest delivery the log still holds): while the delivery that ended it is
 * logged, that delivery is the floor, and a failure after it, before the
 * alert was closed, is not hidden.
 */
async function newestFixed(
  adapter: DrizzleAdapter,
  delivered: number | null
): Promise<number | null> {
  const rows = await adapter.select<{
    occurrence: string;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["occurrence", "resolvedAt"],
    where: {
      and: [
        {
          column: "subjectType",
          op: "=",
          value: EMAIL_NOT_SENDING_NOTICE.subjectType,
        },
        { column: "subjectId", op: "=", value: EMAIL_SENDING_SUBJECT },
        { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
      ],
    },
    // ISO occurrences sort as the instants they name.
    orderBy: [{ column: "occurrence", direction: "desc" }],
    limit: FIXED_READ,
  });
  return floorAfterFixed(outagesByStart(rows), delivered);
}

/**
 * One "Email isn't sending" outage, from its alerts: when it began, in ms,
 * and when it was fixed, or `null` while any of its alerts is still open.
 */
interface FixedOrOpenOutage {
  began: number;
  fixedAt: number | null;
}

/**
 * Each outage once, earliest first, from its alerts' rows (one per person):
 * fixed at the latest of its alerts' fix times, and open while any is.
 */
function outagesByStart(
  rows: ReadonlyArray<{ occurrence: string; resolvedAt: unknown }>
): FixedOrOpenOutage[] {
  const outages = new Map<string, FixedOrOpenOutage>();
  for (const row of rows) {
    const began = Date.parse(row.occurrence);
    if (!Number.isFinite(began)) continue;
    const fixedAt = instant(row.resolvedAt);
    const known = outages.get(row.occurrence);
    if (known === undefined) {
      outages.set(row.occurrence, { began, fixedAt });
    } else if (known.fixedAt !== null) {
      known.fixedAt =
        fixedAt === null ? null : Math.max(known.fixedAt, fixedAt);
    }
  }
  return [...outages.values()].sort((a, b) => a.began - b.began);
}

/**
 * The floor {@link newestFixed} reads from `ordered` (earliest first): for
 * each fixed outage no logged delivery has followed, the later of its start
 * and when it was fixed, the fix counted only up to just before the next
 * outage began.
 */
function floorAfterFixed(
  ordered: readonly FixedOrOpenOutage[],
  delivered: number | null
): number | null {
  let floor: number | null = null;
  for (let index = 0; index < ordered.length; index += 1) {
    const outage = ordered[index];
    if (outage.fixedAt === null) continue;
    // A delivery at or after it began is still in the log: that delivery,
    // not the later moment the alert was closed, is when email was going
    // out, so a failure between the two still reads as news.
    if (delivered !== null && delivered >= outage.began) continue;
    const next = ordered[index + 1];
    const fixedBy =
      next === undefined
        ? outage.fixedAt
        : Math.min(outage.fixedAt, next.began - 1);
    floor = latest(floor, Math.max(outage.began, fixedBy));
  }
  return floor;
}

/**
 * Whether the site's environment is not production, so email the log took is
 * where its rule sent it: every email on a local site, and on a staging site
 * every email while no catch-all address was set. Asked of the environment,
 * not of the rule in effect now, which can't tell what an email written to
 * the log earlier was sent under. Where it can't be read, the site is taken
 * for production, and the log reaches nobody.
 */
async function notAProductionSite(): Promise<boolean> {
  try {
    const { siteEmailRule } = await import(
      "../environments/catch-all/email-rule"
    );
    return (await siteEmailRule.now()).environment !== "production";
  } catch {
    return false;
  }
}

/**
 * When an email last reached someone, in ms, or `null` while none has: the
 * newer of the queue's newest sent email and the delivery log's newest
 * accepted delivery, so a direct send and a provider's test count as well.
 *
 * A queued email reached someone when it went to a recipient: one that every
 * recipient was left out of (`excludeRecipients`) was sent to nobody, and its
 * row says so with no kinds of recipient. A row from before either was
 * recorded names neither: a real send. In production, an email the log
 * provider took reached nobody.
 */
async function newestDelivered(
  adapter: DrizzleAdapter,
  logReachesNobody: boolean
): Promise<number | null> {
  const dialect = adapter.getCapabilities().dialect;
  const queue = loadedDialect(dialect).tables.emailQueue;
  const deliveries = deliveriesTableFor(dialect);
  const db = adapter.getDrizzle<SendingDb>();

  const toSomeone = and(
    eq(queue.state, "sent"),
    or(isNull(queue.recipientKinds), ne(queue.recipientKinds, ""))
  );
  const [sent] = await db
    .select({ at: queue.settledAt })
    .from(queue)
    .where(
      logReachesNobody
        ? and(
            toSomeone,
            or(
              isNull(queue.providerType),
              ne(queue.providerType, LOG_PROVIDER_TYPE)
            )
          )
        : toSomeone
    )
    .orderBy(desc(queue.settledAt))
    .limit(1);

  const accepted = eq(deliveries.status, "sent");
  const [delivered] = await db
    .select({ at: deliveries.createdAt })
    .from(deliveries)
    .where(
      logReachesNobody
        ? and(accepted, ne(deliveries.providerType, LOG_PROVIDER_TYPE))
        : accepted
    )
    .orderBy(desc(deliveries.createdAt))
    .limit(1);

  const instants = [instant(sent?.at), instant(delivered?.at)].flatMap(at =>
    at === null ? [] : [at]
  );
  return instants.length === 0 ? null : Math.max(...instants);
}

/** The jobs table, as the job queue names it (`JobsRepository`). */
const JOBS_TABLE = "nextly_jobs";

/** Of these jobs, the ones that have made at least one attempt. */
async function jobsAttempted(
  adapter: DrizzleAdapter,
  jobIds: readonly string[]
): Promise<ReadonlySet<string>> {
  if (jobIds.length === 0) return new Set();
  const rows = await adapter.select<{ id: string; attemptCount: unknown }>(
    JOBS_TABLE,
    {
      columns: ["id", "attemptCount"],
      where: { and: [{ column: "id", op: "IN", value: [...jobIds] }] },
    }
  );
  return new Set(
    rows.filter(row => Number(row.attemptCount) > 0).map(row => row.id)
  );
}

/** How many emails the alert says, as it says it: a band, not a count. */
export type UnsentBand = "some" | "ten" | "hundred";

/**
 * The band `unsent` falls in. The alert's words come from its stored
 * snapshot, so a count it named would go stale while more emails queue; a
 * band changes only at 10 and at 100, and the alert is shown again only then.
 */
export function unsentBand(unsent: number): UnsentBand {
  if (unsent >= UNSENT_EMAILS_COUNTED) return "hundred";
  if (unsent >= 10) return "ten";
  return "some";
}

const BAND_WORDS: Record<UnsentBand, string> = {
  some: "Emails haven't been sent.",
  ten: "10 or more emails haven't been sent.",
  hundred: "100 or more emails haven't been sent.",
};

const notSendingData = z.object({
  band: z.enum(["some", "ten", "hundred"]),
  /** When the outage began, as an ISO string: the alert's occurrence. */
  since: z.string(),
});

export type EmailNotSendingNoticeData = z.infer<typeof notSendingData>;

/**
 * What the rule reads, from the running install: none while the email
 * service is not registered (a test, or a boot that has not reached it).
 */
export function installedSendingDeps(): EmailSendingDeps | null {
  if (!container.has("adapter")) return null;
  return { adapter: container.get<DrizzleAdapter>("adapter") };
}

export const EMAIL_NOT_SENDING_NOTICE =
  defineNoticeKind<EmailNotSendingNoticeData>({
    key: "email.not-sending",
    // A site problem, open until email flows again, and critical, so the
    // Inbox button is marked while it is open.
    intent: "operational",
    critical: true,
    label: "Email isn't sending",
    subjectType: "email-sending",
    data: notSendingData,
    // A system alert, for those of its holders who can open the email
    // settings it links to (Settings › Email › Sending asks this read).
    audience: SYSTEM_ALERTS_AUDIENCE,
    alsoHolding: EMAIL_SETTINGS_SCREEN,
    // Never by email, which would not arrive, so a person's settings say it
    // can't be emailed rather than offer an Email switch; always in the app.
    channels: { inApp: true, email: "never" },
    render: data => ({
      title: "Email isn't sending",
      body: `${BAND_WORDS[data.band]} Check the email settings.`,
    }),
    link: ids =>
      Promise.resolve(
        new Map(ids.map(id => [id, EMAIL_SETTINGS_PATH] as const))
      ),
    // Fixed once email sends again, by the same rule; when the rule cannot
    // be asked, none, so an alert is never closed on a guess.
    resolve: async ids => {
      const deps = installedSendingDeps();
      if (deps === null) return new Set<string>();
      try {
        const { notSending } = await readEmailSending(deps);
        return notSending ? new Set<string>() : new Set(ids);
      } catch {
        return new Set<string>();
      }
    },
  });

/** What a check writes with, beside what the rule reads. */
export interface EmailSendingCheckDeps extends EmailSendingDeps {
  notices: NoticesService;
}

/** The order of the bands, for keeping the higher of two. */
const BAND_RANK: Record<UnsentBand, number> = { some: 0, ten: 1, hundred: 2 };

/**
 * The outages the open alerts report, one for each occurrence, with the
 * highest band any of its alerts showed. Every person's alert of one
 * occurrence carries the same snapshot, so a few rows say it.
 */
async function openOutages(adapter: DrizzleAdapter): Promise<ReportedOutage[]> {
  const rows = await adapter.select<{ occurrence: string; data: unknown }>(
    NOTICES_TABLE,
    {
      columns: ["occurrence", "data"],
      where: {
        and: [
          // The subject's type and id lead the notices' subject index.
          {
            column: "subjectType",
            op: "=",
            value: EMAIL_NOT_SENDING_NOTICE.subjectType,
          },
          { column: "subjectId", op: "=", value: EMAIL_SENDING_SUBJECT },
          { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
          { column: "resolvedAt", op: "IS NULL" },
        ],
      },
    }
  );
  const outages = new Map<string, ReportedOutage>();
  for (const row of rows) {
    const band = bandOf(row.data);
    const known = outages.get(row.occurrence);
    if (known === undefined) {
      const startedAt = Date.parse(row.occurrence);
      outages.set(row.occurrence, {
        occurrence: row.occurrence,
        startedAt: Number.isFinite(startedAt) ? startedAt : null,
        ...(band === undefined ? {} : { band }),
      });
    } else if (band !== undefined) {
      known.band = higherBand(known.band, band);
    }
  }
  return [...outages.values()];
}

/**
 * The band an alert's snapshot shows. A JSON column comes back parsed on
 * some dialects and as text on others; a snapshot that cannot be read shows
 * no band to keep.
 */
function bandOf(stored: unknown): UnsentBand | undefined {
  let data: unknown = stored;
  if (typeof stored === "string") {
    try {
      data = JSON.parse(stored);
    } catch {
      return undefined;
    }
  }
  const parsed = notSendingData.safeParse(data);
  return parsed.success ? parsed.data.band : undefined;
}

/** The higher of two bands, either of which may be missing. */
function higherBand(
  kept: UnsentBand | undefined,
  counted: UnsentBand
): UnsentBand {
  return kept !== undefined && BAND_RANK[kept] > BAND_RANK[counted]
    ? kept
    : counted;
}

/** How many times a check reads again after it wrote, at most. */
const CHECK_PASSES = 3;

/**
 * Check whether email is going out, and say so: while it is not, the alert is
 * recorded for everyone its audience reaches now; an outage that has ended is
 * marked fixed.
 *
 * Checks run alongside each other (each queued email's attempt, the jobs
 * run), so each one is safe against the others:
 *
 * - it closes only the alerts it read before the queue, and of those only
 *   the ones its read finds over (an email delivered since they began). An
 *   alert another check records meanwhile is never closed by this one's
 *   older read, and one still going on is never closed, even reported
 *   twice, so every fixed alert marks a moment email was going out
 *   ({@link newestFixed});
 * - after it records, it reads again: a send that went through while it
 *   decided, whose own check ran before this record, ends the outage then,
 *   rather than at the next jobs run. It reads again for as long as its
 *   write changed something, a few times at most.
 */
export async function checkEmailSending(
  deps: EmailSendingCheckDeps,
  now: Date = new Date()
): Promise<void> {
  for (let pass = 0; pass < CHECK_PASSES; pass += 1) {
    if (!(await checkOnce(deps, now))) return;
  }
}

/** One read of the rule, and what it says to write. True when it recorded news. */
async function checkOnce(
  deps: EmailSendingCheckDeps,
  now: Date
): Promise<boolean> {
  const { state, reported, ongoing } = await readOutage(deps, now);
  // The outage already reported keeps its start; a new one starts when it
  // went wrong, which every check finds alike.
  const kept = state.notSending
    ? (ongoing.find(outage => outage.startedAt === state.startedAt) ??
      ongoing[0])
    : undefined;
  for (const outage of reported) {
    if (ongoing.includes(outage)) continue;
    await deps.notices.resolve({
      kind: EMAIL_NOT_SENDING_NOTICE,
      subjectId: EMAIL_SENDING_SUBJECT,
      occurrence: outage.occurrence,
    });
  }
  if (!state.notSending) return false;
  const since =
    kept?.occurrence ??
    new Date(state.startedAt ?? now.getTime()).toISOString();
  // The band only rises within an outage: a lower count shown again would
  // make the alert unread for news that is better, not worse.
  const band = higherBand(kept?.band, unsentBand(state.unsent));
  const written = await deps.notices.recordForAudience({
    kind: EMAIL_NOT_SENDING_NOTICE,
    subjectId: EMAIL_SENDING_SUBJECT,
    occurrence: since,
    data: { band, since },
    actor: null,
  });
  return written.some(result => result.created || result.replaced === true);
}

/**
 * {@link checkEmailSending} on the running install, for the paths that report
 * as a side effect (boot, and each queued email's attempt). Never throws: a check
 * that cannot run must not fail what it rides on.
 */
export async function checkEmailSendingQuietly(now?: Date): Promise<void> {
  const deps = installedSendingDeps();
  if (deps === null || !container.has("noticesService")) return;
  try {
    await checkEmailSending(
      { ...deps, notices: container.get<NoticesService>("noticesService") },
      now
    );
  } catch (error) {
    // The queue or notices table not created yet, or a database briefly
    // unavailable: the next check says it. Logged, so a check that keeps
    // failing is not a silence.
    warnQuietly(
      container.has("logger") ? container.get<Logger>("logger") : undefined,
      "Whether email is sending could not be checked.",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
}

/** The slug of the sweep that checks email on every jobs run. */
export const EMAIL_SENDING_CHECK_JOB = "nextly:email-sending-check";

/**
 * The sweep that checks email on every jobs run, so an outage on a site that
 * sends nothing new is still reported, and a fix still marks it fixed. `deps`
 * answers null while the notices service isn't registered, and the run then
 * has nothing to check with.
 */
export function createEmailSendingCheckJob(
  deps: () => EmailSendingCheckDeps | null
): JobDefinition {
  return defineJob({
    slug: EMAIL_SENDING_CHECK_JOB,
    sweep: true,
    handler: async (_input, context) => {
      const installed = deps();
      if (installed === null) return;
      await checkEmailSending(installed, context.now);
    },
  });
}
