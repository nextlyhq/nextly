/**
 * "Email isn't sending": the one rule for whether the site's email is going
 * out, the alert it raises, and the Needs attention item that counts it.
 *
 * ## The rule
 *
 * Email is not sending while either holds:
 *
 * - **sending keeps failing**: the newest attempt across the queue failed and
 *   nothing has been sent since. A provider that refuses every email (a wrong
 *   key, a sender it will not take) fails each one for good at once, so this
 *   holds whether or not anything is still waiting;
 * - **emails are waiting that cannot go**: at least one queued email is
 *   waiting or being sent, and either no provider can send it (none is set,
 *   or the one a send would use cannot be built here), or one is more than
 *   `LATE_QUEUED_EMAIL_MS` (15 minutes) past due, the queued email warning's
 *   own threshold: the jobs trigger is not running;
 * - **in production, no provider is delivering**: an email was written to the
 *   server log by the log provider, which a send falls back to when no
 *   provider is set up, after the newest email that reached someone. In
 *   development the log provider is the intended setup and counts as sent.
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
 * At boot and on each queued send (with the late-email warning), after each
 * queued email's attempt, and on every jobs run ({@link createEmailSendingCheckJob}).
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
import { defineJob, type JobDefinition } from "../jobs/job-registry";
import { defineNoticeKind, type NoticeAudience } from "../notices/notice-kinds";
import type { NoticesService } from "../notices/notices-service";

import { lateQueuedEmails } from "./queued-email-warning";
import { LOG_PROVIDER_TYPE } from "./services/providers/log-provider";

/** What the alert is about: the site's email as a whole. */
export const EMAIL_SENDING_SUBJECT = "email-sending";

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
const EMAIL_SETTINGS_PATH = "/admin/email/sending";

/** Whether the site's email is going out, and how many emails are not. */
export interface EmailSendingState {
  /** True while the rule above holds. */
  notSending: boolean;
  /**
   * Emails not sent since the outage began, up to one past
   * {@link UNSENT_EMAILS_COUNTED}: a count above it means more than it.
   */
  unsent: number;
  /** When the oldest of them was queued, in ms; `null` when there are none. */
  oldestUnsentAt: number | null;
}

/** What the rule reads: the database, and whether a provider can send. */
export interface EmailSendingDeps {
  adapter: DrizzleAdapter;
  /**
   * Whether a send without a named provider has one it can use, answered as
   * the send itself resolves it (`EmailService.isConfigured`).
   */
  providerUsable: () => Promise<boolean>;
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
  // with a failure) or failed for good. Its row was last written by that
  // attempt.
  const [failed] = await db
    .select({ at: queue.updatedAt })
    .from(queue)
    .where(
      and(isNotNull(queue.failure), inArray(queue.state, ["waiting", "failed"]))
    )
    .orderBy(desc(queue.updatedAt))
    .limit(1);
  const newestFailure = instant(failed?.at);

  // Settled after the newest email that reached someone (every one, while
  // none ever did).
  const sinceNewestSent = (state: SQL | undefined) =>
    newestSent === null ? state : and(state, gt(queue.settledAt, newestSent));
  // Not sent since the outage began: still to go, failed, or, in production,
  // written to the log, after the newest email that was sent.
  const unsentRows = await db
    .select({ state: queue.state, createdAt: queue.createdAt })
    .from(queue)
    .where(
      or(
        inArray(queue.state, ["waiting", "sending"]),
        sinceNewestSent(eq(queue.state, "failed")),
        ...(logReachesNobody
          ? [
              sinceNewestSent(
                and(sentState, eq(queue.providerType, LOG_PROVIDER_TYPE))
              ),
            ]
          : [])
      )
    )
    .orderBy(asc(queue.createdAt))
    .limit(UNSENT_EMAILS_COUNTED + 1);
  const unsent = unsentRows.length;
  const oldestUnsentAt = instant(unsentRows[0]?.createdAt);
  const pending = unsentRows.some(
    row => row.state === "waiting" || row.state === "sending"
  );
  // Sent through the log, in production: no provider is delivering.
  const logged = unsentRows.some(row => row.state === "sent");

  const keepsFailing =
    newestFailure !== null &&
    (newestSent === null || newestFailure > newestSent);
  // Asked only while something waits: with nothing to send, neither a missing
  // provider nor a stopped trigger is holding an email back.
  const cannotGo =
    pending &&
    (!(await deps.providerUsable()) ||
      (await lateQueuedEmails(deps.adapter, now)) > 0);

  // An outage is about emails: with none unsent there is nothing to report.
  const notSending = unsent > 0 && (keepsFailing || cannotGo || logged);
  return { notSending, unsent, oldestUnsentAt };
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
  if (!container.has("adapter") || !container.has("emailService")) {
    return null;
  }
  const adapter = container.get<DrizzleAdapter>("adapter");
  const email = container.get<{ isConfigured(): Promise<boolean> }>(
    "emailService"
  );
  return { adapter, providerUsable: () => email.isConfigured() };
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

/** The open alert's occurrence: when the outage it reports began. */
async function openOccurrence(
  adapter: DrizzleAdapter
): Promise<string | undefined> {
  const [row] = await adapter.select<{ occurrence: string }>(NOTICES_TABLE, {
    columns: ["occurrence"],
    where: {
      and: [
        { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
        { column: "subjectId", op: "=", value: EMAIL_SENDING_SUBJECT },
        { column: "resolvedAt", op: "IS NULL" },
      ],
    },
    limit: 1,
  });
  return row?.occurrence;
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
  // when its oldest unsent email was queued, which every check finds alike.
  const since =
    (await openOccurrence(deps.adapter)) ??
    new Date(state.oldestUnsentAt ?? now.getTime()).toISOString();
  await deps.notices.recordForAudience({
    kind: EMAIL_NOT_SENDING_NOTICE,
    subjectId: EMAIL_SENDING_SUBJECT,
    occurrence: since,
    data: { band: unsentBand(state.unsent), since },
    actor: null,
  });
}

/**
 * {@link checkEmailSending} on the running install, for the paths that report
 * as a side effect (boot, a queued send, an attempt). Never throws: a check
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
  } catch {
    // The queue or notices table not created yet, or a database briefly
    // unavailable: the next check says it.
  }
}

/** The slug of the sweep that checks email on every jobs run. */
export const EMAIL_SENDING_CHECK_JOB = "nextly:email-sending-check";

/**
 * The sweep that checks email on every jobs run, so an outage on a site that
 * sends nothing new is still reported, and a fix still marks it fixed.
 */
export function createEmailSendingCheckJob(
  deps: () => EmailSendingCheckDeps
): JobDefinition {
  return defineJob({
    slug: EMAIL_SENDING_CHECK_JOB,
    sweep: true,
    handler: async (_input, context) => {
      await checkEmailSending(deps(), context.now);
    },
  });
}
