/**
 * The Inbox alert for scheduled work, opened and fixed from the one answer
 * to whether it is running (`readScheduledWorkHealth`), as that answer is
 * read: a stopped runner cannot report on itself, so a read is the only
 * moment anything can.
 *
 * Late or not running, the alert is recorded for everyone who may manage
 * background jobs, under the incident it belongs to: the last pass that ran
 * before work stopped, or "never". A person recorded for the first time in
 * the incident is emailed, where they turned its email on, straight through
 * the provider. Running again with nothing due left over, the alert is fixed
 * for everyone.
 *
 * What was last recorded is remembered per install, and an unchanged answer
 * is not recorded again for five minutes; then it is, so a person given the
 * permission since receives it, and the count of waiting emails is read
 * again.
 *
 * Reads overlap, so an answer can be older than one already recorded. The
 * open alerts are read before the answer is (`scheduledWorkAlertsBefore`),
 * and a healthy answer closes only those still as they were read: one a
 * newer answer reported in between stays open. An unchanged answer is left
 * as it stands only while the alert was open before it, so one closed by
 * any path while its problem stands is opened again by the next read.
 *
 * @module domains/health/scheduled-work-alert
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import type { Logger } from "../../services/shared";
import { lateQueuedEmails } from "../email/queued-email-warning";
import { sendScheduledWorkEmail } from "../email/scheduled-work-email";
import type { EmailService } from "../email/services/email-service";
import { registeredNoticeKind } from "../notices/notice-kinds";
import type {
  NoticesService,
  OpenAlertAsRead,
} from "../notices/notices-service";
import {
  SCHEDULED_WORK_NOTICE,
  SCHEDULED_WORK_SUBJECT,
  type ScheduledWorkNoticeData,
} from "../notices/scheduled-work-notice";

import type { ScheduledWorkHealth } from "./health-types";

/** How long an unchanged answer is not recorded again. */
const UNCHANGED_FOR_MS = 5 * 60_000;

/** What each install last recorded, and when. */
const lastRecorded = new WeakMap<object, { report: string; at: number }>();

/** A service from the container, when the install has it. */
function installed<T>(name: string): T | undefined {
  return container.has(name) ? container.get<T>(name) : undefined;
}

/**
 * The incident an answer belongs to: the last pass before scheduled work
 * stopped. Every read until a pass runs again names the same one.
 */
function incidentOf(health: ScheduledWorkHealth): string {
  return health.lastPassStartedAt ?? "never";
}

/** The installed logger's warning, when there is one. */
function warn(message: string, error: unknown): void {
  installed<Pick<Logger, "warn">>("logger")?.warn(message, {
    error: error instanceof Error ? error.message : String(error),
  });
}

/**
 * The open alerts, by their write times, read before the answer is: what a
 * healthy answer may close. Never throws: unknown, nothing is closed, and the next read
 * closes it.
 */
export async function scheduledWorkAlertsBefore(): Promise<
  readonly OpenAlertAsRead[]
> {
  const notices = installed<NoticesService>("noticesService");
  if (notices === undefined) return [];
  try {
    return await notices.openAlerts(SCHEDULED_WORK_NOTICE, [
      SCHEDULED_WORK_SUBJECT,
    ]);
  } catch (error) {
    warn(
      "The scheduled work alert could not be read; the next read fixes it",
      error
    );
    return [];
  }
}

/**
 * Record or fix the alert for this answer, read after `before`. Never
 * throws: the answer is what its reader asked for, and an alert that could
 * not be written now is written by the next read.
 */
export async function recordScheduledWorkAlert(
  adapter: DrizzleAdapter,
  health: ScheduledWorkHealth,
  before: readonly OpenAlertAsRead[],
  now: Date = new Date()
): Promise<void> {
  const notices = installed<NoticesService>("noticesService");
  if (notices === undefined) return;
  try {
    if (health.level === "none") {
      lastRecorded.delete(notices);
      // Only the alerts as read before this answer: one a newer answer
      // reported since is that answer's, and stays open.
      await notices.resolveIfUnchanged(before);
      return;
    }
    const incident = incidentOf(health);
    // The answer as read, before anything more is asked of the queue: an
    // unchanged one recorded in the last five minutes is left as it stands.
    const report = JSON.stringify({
      incident,
      level: health.level,
      missedReleases: health.missedReleases,
    });
    const last = lastRecorded.get(notices);
    // Left as it stands only while the alert was open before this answer:
    // one closed since it was recorded is recorded again, which opens it.
    if (
      before.length > 0 &&
      last !== undefined &&
      last.report === report &&
      now.getTime() - last.at < UNCHANGED_FOR_MS
    ) {
      return;
    }
    const data: ScheduledWorkNoticeData = {
      level: health.level,
      lastPassStartedAt: health.lastPassStartedAt,
      missedReleases: health.missedReleases,
      // Queued email waits on the same stopped queue: said here, in this
      // one alert, rather than as a second one about email.
      waitingEmails: await lateQueuedEmails(adapter, now),
    };
    const written = await notices.recordForAudience({
      kind: SCHEDULED_WORK_NOTICE,
      subjectId: SCHEDULED_WORK_SUBJECT,
      occurrence: incident,
      data,
      // The site's own finding, not anyone's act.
      actor: null,
      // Work can stop, start and stop again with no pass between, under the
      // same incident: its alert opens again.
      onRepeat: "reopen",
    });
    // One alert for the runner: an incident before this one that no read
    // saw end (a pass ran and work stopped again in between) is over.
    await notices.resolve({
      kind: SCHEDULED_WORK_NOTICE,
      subjectId: SCHEDULED_WORK_SUBJECT,
      exceptOccurrence: incident,
    });
    lastRecorded.set(notices, { report, at: now.getTime() });
    // Emailed once per incident: only as a person's alert is first made.
    const first = written.filter(each => each.created).map(each => each.userId);
    // The kind as registered, which each person's settings are read for.
    const kind = registeredNoticeKind(SCHEDULED_WORK_NOTICE.key);
    const wanting: string[] = [];
    for (const userId of kind === undefined ? [] : first) {
      if (kind !== undefined && (await notices.emailWanted(userId, kind))) {
        wanting.push(userId);
      }
    }
    await sendScheduledWorkEmail(
      {
        db: adapter,
        email: installed<EmailService>("emailService") ?? null,
      },
      wanting,
      incident,
      data
    );
  } catch (error) {
    warn(
      "The scheduled work alert could not be recorded; the next read records it",
      error
    );
  }
}
