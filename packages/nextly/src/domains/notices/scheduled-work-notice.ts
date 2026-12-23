/**
 * The alert scheduled work raises when it is late or not running: one for
 * the site, a system alert, for everyone who receives system alerts and may
 * manage background jobs (`notices/system-alerts`; super admins by default),
 * the people who can press Run now.
 *
 * A warning while it is late (a job has waited more than 15 minutes), and
 * critical once a scheduled release or publish was missed. Its words say
 * when the queue last ran, how much is waiting, and, while email is waiting
 * on the same queue, how many emails: a stopped queue is one problem, told
 * once, not again as email that is not sending.
 *
 * Nothing records the moment scheduled work stops, since what stopped is the
 * thing that would record it. So the alert is worked out on read, from the
 * one rule System health and the banners ask (`readScheduledWorkHealth`),
 * which records or fixes it as it answers: whenever anyone's alerts are
 * read, and whenever the admin asks whether scheduled work is running.
 *
 * One incident is one item, named by the last pass that ran before it
 * stopped. A count that moves rewrites it in place; late becoming critical
 * reports it anew. It cannot be marked Done while it is open, and it clears
 * itself once a pass has run and nothing due is left over.
 *
 * Its email is off unless a person turns it on, and goes only while the
 * site's "Email system alerts" is on. Turned on, it is sent once per
 * incident, straight through the email provider, never through the job
 * queue that is not running (`email/scheduled-work-email`).
 *
 * Registered by the jobs registration (`register-jobs`).
 *
 * @module domains/notices/scheduled-work-notice
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { container } from "../../di/container";
import type { WidgetScope } from "../widgets/widget-scope";

import { defineNoticeKind, type OperationalNoticeKind } from "./notice-kinds";
import {
  JOBS_SCREEN,
  SYSTEM_ALERTS_AUDIENCE,
  systemAlertSiteEmail,
} from "./system-alerts";

/** The one subject of the alert: the site's scheduled work. */
export const SCHEDULED_WORK_SUBJECT = "site";

/** What the alert keeps of scheduled work that is late or not running. */
const scheduledWorkData = z.object({
  /** Late (a warning) or not running (critical). */
  level: z.enum(["late", "not-running"]),
  /** When the last pass started, as an ISO time, or `null` for never. */
  lastPassStartedAt: z.string().nullable(),
  /** Scheduled releases and single-document publishes now overdue. */
  missedReleases: z.number().int(),
  /** Queued emails waiting more than 15 minutes past due on the queue. */
  waitingEmails: z.number().int(),
});

export type ScheduledWorkNoticeData = z.infer<typeof scheduledWorkData>;

/** The most waiting emails the words count; past it, "or more". */
const EMAILS_COUNTED = 100;

/** `n` of a thing, singular for one. */
function counted(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** How long ago, in the largest whole unit: "42 minutes", "3 hours". */
function ago(iso: string, now: Date): string {
  const minutes = Math.max(
    0,
    Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000)
  );
  if (minutes < 60) return counted(minutes, "minute", "minutes");
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return counted(hours, "hour", "hours");
  return counted(Math.floor(hours / 24), "day", "days");
}

/**
 * The alert's words, from its snapshot, with when it last ran said as of
 * `now`: the Inbox and the email say the same.
 */
export function scheduledWorkWords(
  data: ScheduledWorkNoticeData,
  now: Date = new Date()
): { title: string; body: string } {
  const lastRan =
    data.lastPassStartedAt === null
      ? "It has never run."
      : `Last ran ${ago(data.lastPassStartedAt, now)} ago.`;
  const emails =
    data.waitingEmails === 0
      ? ""
      : ` ${
          data.waitingEmails > EMAILS_COUNTED
            ? `${EMAILS_COUNTED} or more emails are`
            : counted(data.waitingEmails, "email is", "emails are")
        } waiting to be sent.`;
  if (data.level === "not-running") {
    return {
      title: "Scheduled work isn't running: a scheduled release was missed",
      body: `${counted(data.missedReleases, "scheduled release or publish is", "scheduled releases or publishes are")} overdue.${emails} ${lastRan}`,
    };
  }
  return {
    title: "Scheduled work is late",
    body: `Jobs have waited more than 15 minutes.${emails} ${lastRan}`,
  };
}

/** Background Jobs in the admin, where scheduled work is shown and run. */
const BACKGROUND_JOBS_PATH = "/admin/settings/background-jobs";

/** The adapter, when the install has one. */
function installedAdapter(): DrizzleAdapter | null {
  return container.has("adapter")
    ? container.get<DrizzleAdapter>("adapter")
    : null;
}

/**
 * Whether scheduled work is running now, by the one rule, which records or
 * fixes the alert as it answers. Loaded when asked: the rule brings the jobs
 * and releases repositories with it.
 */
async function scheduledWorkNow(): Promise<"none" | "problem" | "unknown"> {
  const adapter = installedAdapter();
  if (adapter === null) return "unknown";
  const { readScheduledWorkHealth } = await import(
    "../health/scheduled-work-health"
  );
  const health = await readScheduledWorkHealth(adapter);
  return health.level === "none" ? "none" : "problem";
}

/** Whether scheduled work is running, kept in one Inbox read's shared work. */
const ANSWER_IN_READ = "scheduled-work:answer";

/**
 * Whether the alert is fixed, for its open alerts' `subjects`, in one read
 * of the Inbox: its check's answer when that found the problem standing, so
 * the rule is read once in the read rather than again. Any other answer is
 * read again now, after the open alerts' write times were read: an answer
 * of "fixed" from before then may be older than an alert written since, and
 * would close it. Without the read's shared work, read now.
 */
async function subjectsFixedIn(
  subjects: readonly string[],
  read: WidgetScope | undefined
): Promise<ReadonlySet<string>> {
  let readHere = read === undefined;
  const found =
    read === undefined
      ? await scheduledWorkNow()
      : await read.getOrCompute(ANSWER_IN_READ, () => {
          readHere = true;
          return scheduledWorkNow();
        });
  const answer =
    found === "problem" || readHere ? found : await scheduledWorkNow();
  return answer === "none" ? new Set(subjects) : new Set<string>();
}

export const SCHEDULED_WORK_NOTICE: OperationalNoticeKind<ScheduledWorkNoticeData> =
  defineNoticeKind<ScheduledWorkNoticeData>({
    key: "jobs.not-running",
    intent: "operational",
    // Critical once a release was missed; late is a warning.
    critical: true,
    criticalWhen: data => data.level === "not-running",
    label: "Scheduled work isn't running",
    subjectType: "scheduled-work",
    data: scheduledWorkData,
    render: data => scheduledWorkWords(data),
    link: ids =>
      Promise.resolve(
        new Map(
          ids
            .filter(id => id === SCHEDULED_WORK_SUBJECT)
            .map(id => [id, BACKGROUND_JOBS_PATH])
        )
      ),
    // A system alert, for those of its holders who can open the jobs screen
    // it links to and press Run now there.
    audience: SYSTEM_ALERTS_AUDIENCE,
    alsoHolding: JOBS_SCREEN,
    // Its email goes only while the site's "Email system alerts" is on. A
    // critical kind may have a site switch: while it is off, the person's
    // In the app is held on (`notice-settings`), so it still reaches them.
    siteEmail: systemAlertSiteEmail,
    // Fixed once scheduled work runs with nothing due left over. Without a
    // database to ask, none: an alert is never closed on a guess.
    resolve: subjectsFixedIn,
    // A stopped runner cannot say so: only a read finds it. Its answer is
    // kept in the read's shared work, for the fixed-check that follows.
    check: async read => {
      await (read === undefined
        ? scheduledWorkNow()
        : read.getOrCompute(ANSWER_IN_READ, scheduledWorkNow));
    },
    // A count that moved is the same incident; late becoming critical is not.
    quietRepeat: (standing, next) => standing.level === next.level,
    // Off unless a person turns it on, then sent at once, directly.
    channels: { inApp: true, email: false, emailTiming: "immediate" },
  });
