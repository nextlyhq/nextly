/**
 * "Email isn't sending": the one rule for whether the site's email is going
 * out, the alert it raises, and the Needs attention item that counts it.
 *
 * ## The rule
 *
 * Email is not sending while either holds:
 *
 * - **sending keeps failing**: the newest attempt across the queue that the
 *   provider failed ({@link failureIsTheProviders}) came after the newest
 *   email that was sent. A provider that refuses every email (a wrong
 *   key, a sender it will not take) fails each one for good at once, so this
 *   holds whether or not anything is still waiting;
 * - **emails are stuck**: at least one queued email is more than
 *   `LATE_QUEUED_EMAIL_MS` (15 minutes) past due, the queued email warning's
 *   own threshold: the jobs trigger is not running;
 * - **in production, no provider is delivering**: an email was written to the
 *   server log by the log provider, which a send falls back to when no
 *   provider is set up, after the newest email that reached someone. In
 *   development the log provider is the intended setup and counts as sent.
 *
 * A site with no provider set up, or whose provider cannot be built here,
 * has no separate condition: a send that names no provider then falls back
 * to the log provider (`EmailService.resolveProviderForSend`), which the
 * third condition reports in production.
 *
 * The emails it counts are those not sent since the outage began: the ones
 * waiting or being sent, and the ones that failed (or, in production, went
 * only to the log) after the newest email that was sent. The alert, the Needs attention item and the check that fixes the
 * alert all ask {@link readEmailSending}, so they never disagree.
 *
 * ## The alert
 *
 * One open alert per outage, about the subject {@link EMAIL_SENDING_SUBJECT},
 * for every super admin and everyone who may change the email settings. Its
 * occurrence is when the outage began, read back from the open alert on each
 * later check, so a check repeats the same alert: a person given the
 * permission since gets it, and those who have it are left alone. The count
 * it shows is banded (fewer than 10, 10 or more, 100 or more), so it is shown
 * again, unread, only when the count crosses a band, not with every new
 * email. It is never emailed, since the email would not arrive, and it stays
 * in the app for everyone it reaches. Once email sends again the check marks
 * it fixed, and so does any read of the person's alerts (`resolve`), so it
 * closes even when nothing else runs the check.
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
import { warnQuietly } from "../retention/safe-log";

import { lateQueuedEmails } from "./queued-email-warning";
import { LOG_PROVIDER_TYPE } from "./services/providers/log-provider";

/** What the alert is about: the site's email as a whole. */
const EMAIL_SENDING_SUBJECT = "email-sending";

/**
 * Who receives the alert and sees the Needs attention item: everyone who may
 * change the email settings, super admins included (`hasPermission` answers
 * yes for them).
 */
export const EMAIL_SENDING_AUDIENCE: NoticeAudience = {
  action: "update",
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
   * someone; for emails that are only stuck, when the oldest of them was
   * queued. `null` while email is going out.
   */
  startedAt: number | null;
}

/** What the rule reads: the database the queue is in. */
export interface EmailSendingDeps {
  adapter: DrizzleAdapter;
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

/** The newest failed attempts judged for whether the provider failed. */
const FAILURES_JUDGED = 200;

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
 * an address that does not exist, or a template that cannot be rendered,
 * says nothing about the provider. Judged by status, which is what the queue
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
  const { retryable, status, template } = failure as {
    retryable?: unknown;
    status?: unknown;
    template?: unknown;
  };
  if (template === true) return false;
  if (retryable !== false || typeof status !== "number") return true;
  return ACCOUNT_REFUSALS.has(status);
}

/** A stored instant read back as ms, or `null` for none. */
function instant(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const ms = Number(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Whether the site's email is going out now: the one rule the alert, its fix
 * and Needs attention all ask.
 *
 * Reads the queue's own table: the newest email sent, the newest failed
 * attempt, and the emails not sent since (the queue keeps a settled email for
 * seven days, which bounds these reads).
 */
export async function readEmailSending(
  deps: EmailSendingDeps,
  now: Date = new Date()
): Promise<EmailSendingState> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const queue = loadedDialect(dialect).tables.emailQueue;
  const db = deps.adapter.getDrizzle<SendingDb>();

  // In production an email the log provider took was written to the server
  // log and reached nobody: with no provider set up, every send goes there.
  // In development that is the intended setup, and it counts as sent.
  const logReachesNobody = isProductionRuntime();
  const sentState = eq(queue.state, "sent");
  // A row from before the provider was recorded names none: a real send.
  const reachedSomeone = logReachesNobody
    ? and(
        sentState,
        or(
          isNull(queue.providerType),
          ne(queue.providerType, LOG_PROVIDER_TYPE)
        )
      )
    : sentState;

  const [sent] = await db
    .select({ at: queue.settledAt })
    .from(queue)
    .where(reachedSomeone)
    .orderBy(desc(queue.settledAt))
    .limit(1);
  const newestSent = instant(sent?.at);

  // An attempt that failed leaves its failure on the row: retrying (waiting
  // with a failure) or failed for good. Only a failure of the provider
  // counts, judged here on the newest rows, as the stored failure is JSON no
  // dialect filters alike.
  const failureRows = await db
    .select({
      state: queue.state,
      failure: queue.failure,
      jobId: queue.jobId,
      updatedAt: queue.updatedAt,
      settledAt: queue.settledAt,
    })
    .from(queue)
    .where(
      and(isNotNull(queue.failure), inArray(queue.state, ["waiting", "failed"]))
    )
    .orderBy(desc(queue.updatedAt))
    .limit(FAILURES_JUDGED);
  const attempted = await jobsAttempted(
    deps.adapter,
    failureRows.flatMap(row =>
      row.state === "waiting" && typeof row.jobId === "string"
        ? [row.jobId]
        : []
    )
  );
  // When each provider failure was the attempt's. A failed email settled at
  // its last attempt. A waiting one was last written by its attempt, unless a
  // person retried it since: Retry keeps the last failure and moves the email
  // to a new job, so its failure counts again only once that job has tried.
  const failedAt = failureRows.flatMap(row => {
    if (!failureIsTheProviders(row.failure)) return [];
    const at =
      row.state === "failed"
        ? instant(row.settledAt)
        : typeof row.jobId === "string" && attempted.has(row.jobId)
          ? instant(row.updatedAt)
          : null;
    return at === null ? [] : [at];
  });
  const after = newestSent ?? Number.NEGATIVE_INFINITY;
  const failedSince = failedAt.filter(at => at > after);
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

  // A late email's job exists only while it waits: the queue's own rule.
  const stuck = (await lateQueuedEmails(deps.adapter, now)) > 0;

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

  // An outage is about emails: with none unsent there is nothing to report.
  const notSending = unsent > 0 && (keepsFailing || stuck || loggedAt !== null);
  if (!notSending) return { notSending, unsent, startedAt: null };

  // Dated from what went wrong after the newest email that reached someone,
  // never from an older email still retrying, so an outage after a fixed one
  // is a new one; for emails that are only stuck, the oldest waiting one.
  const wentWrong = [...failedSince, ...(loggedAt === null ? [] : [loggedAt])];
  if (wentWrong.length > 0) {
    return { notSending, unsent, startedAt: Math.min(...wentWrong) };
  }
  const [oldestWaiting] = await db
    .select({ at: queue.createdAt })
    .from(queue)
    .where(inArray(queue.state, ["waiting", "sending"]))
    .orderBy(asc(queue.createdAt))
    .limit(1);
  const startedAt = instant(oldestWaiting?.at) ?? now.getTime();
  return { notSending, unsent, startedAt };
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
    audience: EMAIL_SENDING_AUDIENCE,
    // Never by email, which would not arrive; always in the app.
    channels: { inApp: true, email: false },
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
 * The open alert, as far as a repeat needs it: its occurrence, which is when
 * the outage it reports began, and the band it last showed.
 */
async function openAlert(
  adapter: DrizzleAdapter
): Promise<{ occurrence: string; band?: UnsentBand } | undefined> {
  const [row] = await adapter.select<{ occurrence: string; data: unknown }>(
    NOTICES_TABLE,
    {
      columns: ["occurrence", "data"],
      where: {
        and: [
          { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
          { column: "subjectId", op: "=", value: EMAIL_SENDING_SUBJECT },
          { column: "resolvedAt", op: "IS NULL" },
        ],
      },
      limit: 1,
    }
  );
  if (row === undefined) return undefined;
  // A JSON column comes back parsed on some dialects and as text on others.
  // A row that cannot be read keeps its start and shows no band to keep.
  let data: unknown = row.data;
  if (typeof row.data === "string") {
    try {
      data = JSON.parse(row.data);
    } catch {
      data = undefined;
    }
  }
  const parsed = notSendingData.safeParse(data);
  return {
    occurrence: row.occurrence,
    ...(parsed.success ? { band: parsed.data.band } : {}),
  };
}

/**
 * Check whether email is going out, and say so: while it is not, the alert is
 * recorded for everyone its audience reaches now; once it is, the alert is
 * marked fixed.
 */
export async function checkEmailSending(
  deps: EmailSendingCheckDeps,
  now: Date = new Date()
): Promise<void> {
  const state = await readEmailSending(deps, now);
  if (!state.notSending) {
    await deps.notices.resolve({
      kind: EMAIL_NOT_SENDING_NOTICE,
      subjectId: EMAIL_SENDING_SUBJECT,
    });
    return;
  }
  // The outage that is already reported keeps its start; a new one starts
  // when it went wrong, which every check finds alike.
  const open = await openAlert(deps.adapter);
  const since =
    open?.occurrence ??
    new Date(state.startedAt ?? now.getTime()).toISOString();
  // The band only rises within an outage: a lower count shown again would
  // make the alert unread for news that is better, not worse.
  const counted = unsentBand(state.unsent);
  const band =
    open?.band !== undefined && BAND_RANK[open.band] > BAND_RANK[counted]
      ? open.band
      : counted;
  await deps.notices.recordForAudience({
    kind: EMAIL_NOT_SENDING_NOTICE,
    subjectId: EMAIL_SENDING_SUBJECT,
    occurrence: since,
    data: { band, since },
    actor: null,
  });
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
