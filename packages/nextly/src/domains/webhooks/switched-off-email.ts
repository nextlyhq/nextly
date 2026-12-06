/**
 * Webhook domain — the one email sent when the site switches an endpoint off.
 *
 * Sent once per switch-off, to everyone who may manage webhooks: every super
 * admin and every person whose role may update webhooks, an active account
 * each. The endpoint's creator is among them while they still may manage
 * webhooks; a creator whose account is gone, deactivated or no longer allowed
 * is not, and the others are still told.
 *
 * The switch-off hands its email to the job queue in its own transaction
 * (`enqueueSwitchedOffEmail`), so the email exists exactly when the switch-off
 * committed. The job below sends it: one email per person, each through
 * core's send under a key made from the endpoint, the switch-off's time and
 * the person, so however often the job runs, the provider is asked once per
 * person. A failure a retry can help is thrown to the job queue, which tries
 * again with backoff; the people already sent theirs are answered from the
 * first send.
 *
 * The email names the endpoint by its name and its address's host only, never
 * the path or query, which often carry the receiver's secret; the failure
 * alerts keep the same rule. Its link leads to the endpoint's page, where a
 * person who may manage webhooks sees the whole address.
 *
 * @module domains/webhooks/switched-off-email
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import type { NextlyServiceConfig } from "../../di/register";
import { NextlyError } from "../../errors";
import { getNextlyLogger } from "../../observability/logger";
import { getPublicOrigin } from "../../shared/lib/get-base-url";
import type { EmailFailure } from "../email/failure";
import { QUEUED_EMAIL_MAX_ATTEMPTS } from "../email/queued-email-job";
import { thrownAttemptFailure } from "../email/queued-send";
import type { EmailService } from "../email/services/email-service";
import { notAcceptedFailure } from "../email/services/send-failures";
import { escapeHtml } from "../email/services/template-engine";
import { defineJob, type JobDefinition } from "../jobs/job-registry";
import { audienceHolders } from "../notices/notice-audience";

import { webhookHost } from "./delivery-failed-notice";
import {
  WEBHOOK_DISABLED_EMAIL_JOB,
  type SwitchedOffEmailJobInput,
} from "./failure-run";

/** Who may manage webhooks: the permission the webhook routes ask for. */
const WEBHOOK_MANAGERS = { action: "update", resource: "webhooks" } as const;

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/** An endpoint's page in the admin, as a path. */
function webhookEndpointPath(webhookId: string): string {
  return `/admin/settings/webhooks/edit/${encodeURIComponent(webhookId)}`;
}

/** An instant as the email writes it, in UTC: "26 Nov 2026, 21:47 UTC". */
function written(at: Date): string {
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at);
  return `${text} UTC`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long events are kept, as the email says it: " for 30 days", or nothing. */
function keptFor(keptForMs: number | false): string {
  if (keptForMs === false) return "";
  const days = Math.max(1, Math.round(keptForMs / DAY_MS));
  return days === 1 ? " for 1 day" : ` for ${days} days`;
}

/**
 * How long the site keeps the events a webhook can be sent, as configured:
 * the webhook class's window, or `false` where they are kept for good
 * (retention turned off, or not set up on this install).
 */
function configuredEventsRetention(): number | false {
  if (!container.has("config")) return false;
  const policy = container.get<NextlyServiceConfig>("config").webhookRetention;
  return policy ? policy.eventsMaxAgeMs : false;
}

/** The email about one switch-off. */
interface SwitchedOffMessage {
  subject: string;
  html: string;
  plainText: string;
}

/**
 * The email's words: the endpoint, its host, since when it failed, how many
 * deliveries failed for good with the last one's time and error, how long
 * events are kept and that their resend is offered once it is turned back on,
 * and a link to the endpoint where the site has a public address.
 */
export function switchedOffMessage(
  switchedOff: SwitchedOffEmailJobInput,
  origin: string | null,
  /** How long events are kept, or `false` when they are kept for good. */
  keptForMs: number | false
): SwitchedOffMessage {
  const at = new Date(switchedOff.at);
  const url =
    origin === null
      ? null
      : `${origin}${webhookEndpointPath(switchedOff.webhookId)}`;
  const deliveries =
    switchedOff.failures === 1
      ? "1 delivery"
      : `${switchedOff.failures} deliveries`;
  const site = origin === null ? "this site" : webhookHost(origin);
  const heading = `Nextly disabled the webhook “${switchedOff.name}”`;
  const paragraphs = [
    `Every delivery to this endpoint failed for more than a day, so Nextly stopped sending to it on ${written(at)}.`,
    `Address: ${switchedOff.host}`,
    `Failing since: ${written(new Date(switchedOff.failingSince))}`,
    `${deliveries} failed for good, the last at ${written(at)} (error: ${switchedOff.reason}).`,
    `Events sent while it’s disabled are kept${keptFor(keptForMs)}. Once it’s turned back on, you’ll be offered to resend them.`,
  ];
  const footer = `You get this because you created this endpoint, or you may manage webhooks on ${site}. It’s the only email about disabling it.`;
  const linkLabel = "Open the endpoint";
  const html = [
    `<h1>${escapeHtml(heading)}</h1>`,
    ...paragraphs.map(text => `<p>${escapeHtml(text)}</p>`),
    ...(url === null
      ? []
      : [`<p><a href="${escapeHtml(url)}">${escapeHtml(linkLabel)}</a></p>`]),
    `<p>${escapeHtml(footer)}</p>`,
  ].join("\n");
  const plainText = [
    heading,
    ...paragraphs,
    ...(url === null ? [] : [`${linkLabel}: ${url}`]),
    footer,
  ].join("\n\n");
  // One line: a name carrying a line break must not become a second header.
  const subject = `Webhook disabled: ${switchedOff.name}`
    .replace(/\s+/g, " ")
    .trim();
  return { subject, html, plainText };
}

/**
 * The key one person's email about one switch-off is sent under: the same
 * however often it is queued, and unlike any other switch-off's.
 */
function switchedOffEmailKey(
  switchedOff: Pick<SwitchedOffEmailJobInput, "webhookId" | "at">,
  userId: string
): string {
  return `webhook-disabled:${switchedOff.webhookId}:${new Date(switchedOff.at).getTime()}:${userId}`;
}

/** The active accounts among `ids`, with their address. */
async function addressesOf(
  db: Pick<DrizzleAdapter, "select">,
  ids: readonly string[]
): Promise<Array<{ id: string; email: string }>> {
  const found: Array<{ id: string; email: string }> = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    const rows = await db.select<{ id: unknown; email: unknown }>("users", {
      columns: ["id", "email"],
      where: {
        and: [
          { column: "id", op: "IN", value: ids.slice(at, at + ID_CHUNK) },
          { column: "isActive", op: "=", value: true },
        ],
      },
    });
    for (const row of rows) {
      if (typeof row.email === "string" && row.email !== "") {
        found.push({ id: String(row.id), email: row.email });
      }
    }
  }
  return found;
}

/** What the email job reads and sends through, resolved on each run. */
export interface SwitchedOffEmailDeps {
  /** The database the recipients are read from. */
  db: DrizzleAdapter;
  /** Core's send service, or `null` where none is registered. */
  email: Pick<EmailService, "isConfigured" | "send"> | null;
}

/** Whether a stored input names a switch-off this job can write about. */
function isSwitchedOffInput(input: unknown): input is SwitchedOffEmailJobInput {
  if (input === null || typeof input !== "object") return false;
  const value = input as Record<string, unknown>;
  return (
    typeof value.webhookId === "string" &&
    typeof value.name === "string" &&
    typeof value.host === "string" &&
    typeof value.at === "string" &&
    typeof value.failingSince === "string" &&
    typeof value.failures === "number" &&
    typeof value.reason === "string"
  );
}

/**
 * One person's email about the switch-off, and why it failed, if it did: by
 * the send's own answer, or by what core's queued email makes of a send that
 * threw.
 */
async function sendOne(
  email: Pick<EmailService, "send">,
  switchedOff: SwitchedOffEmailJobInput,
  message: SwitchedOffMessage,
  person: { id: string; email: string }
): Promise<EmailFailure | undefined> {
  try {
    const outcome = await email.send({
      to: person.email,
      subject: message.subject,
      html: message.html,
      plainText: message.plainText,
      person: { kind: "staff", id: person.id },
      idempotencyKey: switchedOffEmailKey(switchedOff, person.id),
    });
    if (outcome.success) return undefined;
    return outcome.failure ?? notAcceptedFailure();
  } catch (error) {
    return thrownAttemptFailure(error);
  }
}

/**
 * The job that sends a switch-off's email. Nothing is sent where the site
 * sends no email. A failure no retry can help is logged and that person goes
 * without; one a retry can help fails the run, and the queue tries again.
 */
export function createSwitchedOffEmailJob(
  deps: () => SwitchedOffEmailDeps
): JobDefinition<SwitchedOffEmailJobInput> {
  return defineJob<SwitchedOffEmailJobInput>({
    slug: WEBHOOK_DISABLED_EMAIL_JOB,
    // As many attempts as core's queued email makes.
    retry: { maxAttempts: QUEUED_EMAIL_MAX_ATTEMPTS },
    handler: async input => {
      if (!isSwitchedOffInput(input)) return;
      const { db, email } = deps();
      if (email === null || !(await email.isConfigured())) return;
      const message = switchedOffMessage(
        input,
        getPublicOrigin(),
        configuredEventsRetention()
      );
      const holders = await audienceHolders(db, WEBHOOK_MANAGERS);
      let retry = false;
      for (const person of await addressesOf(db, holders)) {
        const failure = await sendOne(email, input, message, person);
        if (failure === undefined) continue;
        if (failure.retryable) {
          retry = true;
          continue;
        }
        getNextlyLogger().warn({
          kind: "webhook-disabled-email-failed",
          message:
            "A disabled webhook's email could not be sent, and trying again would not help",
          webhookId: input.webhookId,
          userId: person.id,
          reason: failure.reason,
        });
      }
      if (retry) {
        throw NextlyError.externalService({
          publicMessage:
            "A disabled webhook's email was not sent to everyone and will be tried again.",
          logContext: { webhookId: input.webhookId },
        });
      }
    },
  });
}
