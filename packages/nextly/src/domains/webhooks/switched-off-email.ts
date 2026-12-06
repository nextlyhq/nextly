/**
 * Webhook domain — the one email sent when the site switches an endpoint off.
 *
 * Sent once per switch-off, to everyone who may manage webhooks: every super
 * admin and every person whose role may update webhooks, an active account
 * each. The endpoint's creator is among them while they still may manage
 * webhooks; a creator whose account is gone, deactivated or no longer allowed
 * is not, and the others are still told.
 *
 * Each person gets their own email through core's queued send, so it is
 * retried through the job queue until it is sent or fails for good, under a
 * key made from the endpoint, the switch-off's time and the person: however
 * often this runs for one switch-off, the provider is asked once per person.
 * It runs after the switch-off has committed, from the drain that switched the
 * endpoint off: the job runner is working then, since it found the failures.
 *
 * The email names the endpoint by its name and its address's host only, never
 * the path or query, which often carry the receiver's secret; the failure
 * alerts keep the same rule.
 *
 * @module domains/webhooks/switched-off-email
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import type { Logger } from "../../services/shared";
import { getPublicOrigin } from "../../shared/lib/get-base-url";
import type { EmailService } from "../email/services/email-service";
import { escapeHtml } from "../email/services/template-engine";
import { errorForLog } from "../media/remove-stored-files";
import { audienceHolders } from "../notices/notice-audience";

import { webhookHost } from "./delivery-failed-notice";
import type { EndpointSwitchedOff } from "./failure-run";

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

/** The email about one switch-off. */
interface SwitchedOffMessage {
  subject: string;
  html: string;
  plainText: string;
}

/**
 * The email's words: the endpoint, its host, since when it failed, how many
 * deliveries failed for good with the last one's time and error, that events
 * are kept 30 days and can be resent once it is enabled, and a link to the
 * endpoint where the site has a public address.
 */
function switchedOffMessage(
  switchedOff: EndpointSwitchedOff,
  origin: string | null
): SwitchedOffMessage {
  const host = webhookHost(switchedOff.url);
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
    `Every delivery to this endpoint failed for more than a day, so Nextly stopped sending to it on ${written(switchedOff.at)}.`,
    `Address: ${host}`,
    `Failing since: ${written(switchedOff.failingSince)}`,
    `${deliveries} failed for good, the last at ${written(switchedOff.at)} (error: ${switchedOff.reason}).`,
    "Events sent while it’s disabled are kept for 30 days. You can resend them once you enable it.",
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
  switchedOff: Pick<EndpointSwitchedOff, "webhookId" | "at">,
  userId: string
): string {
  return `webhook-disabled:${switchedOff.webhookId}:${switchedOff.at.getTime()}:${userId}`;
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

/**
 * Queue the switch-off's email for each person who may manage webhooks, as
 * the installed email service queues it. Nothing is queued where the site
 * sends no email. A person whose email cannot be queued is logged and the
 * others are still sent theirs.
 */
export function switchedOffEmails(
  logger: Pick<Logger, "warn"> | undefined
): (switchedOff: EndpointSwitchedOff) => Promise<void> {
  return async switchedOff => {
    if (!container.has("emailService") || !container.has("adapter")) return;
    const email = container.get<EmailService>("emailService");
    if (!(await email.isConfigured())) return;
    const adapter = container.get<DrizzleAdapter>("adapter");
    const holders = await audienceHolders(adapter, WEBHOOK_MANAGERS);
    const message = switchedOffMessage(switchedOff, getPublicOrigin());
    for (const person of await addressesOf(adapter, holders)) {
      try {
        await email.queue({
          to: person.email,
          subject: message.subject,
          html: message.html,
          plainText: message.plainText,
          person: { kind: "staff", id: person.id },
          idempotencyKey: switchedOffEmailKey(switchedOff, person.id),
        });
      } catch (err) {
        logger?.warn("A disabled webhook's email could not be queued", {
          webhookId: switchedOff.webhookId,
          userId: person.id,
          error: errorForLog(err),
        });
      }
    }
  };
}
