/**
 * The email that says scheduled work is late or not running, for each person
 * who turned it on in their notification settings. Off by default.
 *
 * Sent straight through the email provider (core's `send`), never through
 * the job queue: the queue runs only when scheduled work does, so a queued
 * email about scheduled work not running would wait for the very thing it
 * reports. It goes when a read first records the incident's alert for the
 * person, under a key made from the incident and the person, so it is sent
 * at most once per incident. A send that fails is logged and not tried
 * again: the alert in the Inbox still stands.
 *
 * @module domains/email/scheduled-work-email
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { getNextlyLogger } from "../../observability/logger";
import { getPublicOrigin } from "../../shared/lib/get-base-url";
import { SCHEDULED_WORK_DOCS } from "../health/scheduled-work-health";
import {
  scheduledWorkWords,
  type ScheduledWorkNoticeData,
} from "../notices/scheduled-work-notice";

import type { EmailService } from "./services/email-service";
import { escapeHtml } from "./services/template-engine";
import { activeStaffAddresses } from "./staff-addresses";

/** Background Jobs in the admin, as a path. */
const BACKGROUND_JOBS_PATH = "/admin/settings/background-jobs";

/** The email about one incident. */
interface ScheduledWorkMessage {
  subject: string;
  html: string;
  plainText: string;
}

/**
 * The email's words: the alert's own, then where to run it now and the setup
 * guide, as of `now`.
 */
export function scheduledWorkMessage(
  data: ScheduledWorkNoticeData,
  origin: string | null,
  now: Date = new Date()
): ScheduledWorkMessage {
  const words = scheduledWorkWords(data, now);
  const subject =
    data.level === "not-running"
      ? "Scheduled work isn't running"
      : "Scheduled work is late";
  const jobs = origin === null ? null : `${origin}${BACKGROUND_JOBS_PATH}`;
  const footer =
    "You get this because you turned this email on in your notification settings. It's the only email about this incident.";
  const html = [
    `<h1>${escapeHtml(words.title)}</h1>`,
    `<p>${escapeHtml(words.body)}</p>`,
    ...(jobs === null
      ? []
      : [
          `<p><a href="${escapeHtml(jobs)}">${escapeHtml("Open Background Jobs to run it now")}</a></p>`,
        ]),
    `<p><a href="${escapeHtml(SCHEDULED_WORK_DOCS)}">${escapeHtml("Set up scheduled work")}</a></p>`,
    `<p>${escapeHtml(footer)}</p>`,
  ].join("\n");
  const plainText = [
    words.title,
    words.body,
    ...(jobs === null ? [] : [`Open Background Jobs to run it now: ${jobs}`]),
    `Set up scheduled work: ${SCHEDULED_WORK_DOCS}`,
    footer,
  ].join("\n\n");
  return { subject, html, plainText };
}

/** What the email is sent through. */
export interface ScheduledWorkEmailDeps {
  db: Pick<DrizzleAdapter, "select">;
  /** Core's send service, or `null` where none is registered. */
  email: Pick<EmailService, "isConfigured" | "send"> | null;
}

/**
 * Email these people about the incident, each once, directly through the
 * provider. Never throws: a failure is logged, and the alert still stands.
 */
export async function sendScheduledWorkEmail(
  deps: ScheduledWorkEmailDeps,
  people: readonly string[],
  incident: string,
  data: ScheduledWorkNoticeData
): Promise<void> {
  if (people.length === 0 || deps.email === null) return;
  try {
    if (!(await deps.email.isConfigured())) return;
    const message = scheduledWorkMessage(data, getPublicOrigin());
    for (const person of await activeStaffAddresses(deps.db, people)) {
      const outcome = await deps.email
        .send({
          to: person.email,
          subject: message.subject,
          html: message.html,
          plainText: message.plainText,
          person: { kind: "staff", id: person.id },
          // One email per person per incident, however often it is asked.
          idempotencyKey: `scheduled-work:${incident}:${person.id}`,
        })
        .catch((error: unknown) => ({
          success: false as const,
          error,
        }));
      if (!outcome.success) {
        getNextlyLogger().warn({
          kind: "scheduled-work-email-failed",
          message:
            "The email that scheduled work isn't running could not be sent",
          userId: person.id,
        });
      }
    }
  } catch (error) {
    getNextlyLogger().warn({
      kind: "scheduled-work-email-failed",
      message: "The email that scheduled work isn't running could not be sent",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
