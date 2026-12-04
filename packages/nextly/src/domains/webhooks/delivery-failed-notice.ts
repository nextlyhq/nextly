/**
 * The alert a webhook delivery that failed for good raises: to every super
 * admin and everyone who may manage webhooks, grouped by the address it was
 * sent to ("3 webhook deliveries failed to orders.example.com"), and linked to
 * that webhook's deliveries.
 *
 * One item per failed delivery, about its webhook. Raised when a delivery
 * fails for good on its own account: its retries ran out, the address answered
 * with a status that is never retried (a 4xx), or the webhook is set up so it
 * can never be sent (no signing secret, one that cannot be read, an address
 * that is not allowed). Not raised for a delivery ended because the webhook
 * was turned off or deleted, or whose event cannot be sent: someone chose
 * the first, and the second is not the webhook's to fix.
 *
 * The alert keeps the address's host and what went wrong in fixed words,
 * never the whole address or the receiver's answer: a webhook's path or query
 * often carries its receiver's secret.
 *
 * Fixed by a later delivery to the webhook that succeeds, a redelivery
 * included (the delivery engine says so), or by turning the webhook off or
 * deleting it (the endpoint service says so; the kind's `resolve` finds it
 * too).
 *
 * Registered by the webhooks registration (`register-webhooks`).
 *
 * @module domains/webhooks/delivery-failed-notice
 */
import { z } from "zod";

import { container } from "../../di/container";
import type { Logger } from "../../services/shared";
import { errorForLog } from "../media/remove-stored-files";
import {
  defineNoticeKind,
  type NoticeText,
  type OperationalNoticeKind,
} from "../notices/notice-kinds";
import type { NoticesService } from "../notices/notices-service";
import type { VersionsDbApi } from "../versions/db-api";

/** The webhooks table, as the adapter names it. */
const WEBHOOKS_TABLE = "nextly_webhooks";

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/** Why a delivery failed for good, in the alert's fixed words. */
const DELIVERY_PROBLEMS = [
  "rejected",
  "exhausted",
  "blocked-address",
  "no-signing-secret",
  "unreadable-signing-secret",
] as const;

export type DeliveryProblem = (typeof DELIVERY_PROBLEMS)[number];

/** What the alert keeps of the failed delivery. */
const failedDeliveryData = z.object({
  /** The host the webhook sends to, without its path or query. */
  host: z.string(),
  problem: z.enum(DELIVERY_PROBLEMS),
  /** The status the address answered with, for a rejected delivery. */
  status: z.number().int().optional(),
});

export type FailedDeliveryNoticeData = z.infer<typeof failedDeliveryData>;

/**
 * A webhook's address as the alert names it: its host, with a port when it
 * has one. An address that cannot be read is named as such rather than
 * repeated.
 */
export function webhookHost(url: string): string {
  try {
    return new URL(url).host || "an unreadable address";
  } catch {
    return "an unreadable address";
  }
}

/** What went wrong, in plain words. */
function problemWords(data: FailedDeliveryNoticeData): string {
  switch (data.problem) {
    case "rejected":
      return data.status === undefined
        ? "the address refused it"
        : `the address answered ${data.status}`;
    case "exhausted":
      return "it kept failing and every retry was used";
    case "blocked-address":
      return "its address is not one deliveries may be sent to";
    case "no-signing-secret":
      return "the webhook has no signing secret";
    case "unreadable-signing-secret":
      return "the webhook's signing secret could not be read";
  }
}

/** The alert's text: one delivery and why, or how many failed to a host. */
export function failedDeliveryWords(
  data: FailedDeliveryNoticeData,
  grouped: number
): NoticeText {
  if (grouped > 1) {
    return { title: `${grouped} webhook deliveries failed to ${data.host}` };
  }
  return {
    title: `A webhook delivery to ${data.host} failed`,
    body: `It will not be retried: ${problemWords(data)}.`,
  };
}

/** A webhook's deliveries in the admin, as a path. */
export function webhookDeliveriesPath(webhookId: string): string {
  return `/admin/settings/webhooks/${encodeURIComponent(webhookId)}/deliveries`;
}

/** The adapter's reads, when the install has one. */
function reader(): Pick<VersionsDbApi, "select"> | undefined {
  return container.has("adapter")
    ? container.get<Pick<VersionsDbApi, "select">>("adapter")
    : undefined;
}

/** A webhook as the alert reads it. */
interface WebhookState {
  id: string;
  /** Stored as an integer on SQLite. */
  enabled: unknown;
  deletedAt: unknown;
}

/** These webhooks as stored, read a statement per 500. */
async function webhooksNamed(
  db: Pick<VersionsDbApi, "select">,
  ids: readonly string[]
): Promise<WebhookState[]> {
  const unique = [...new Set(ids)];
  const rows: WebhookState[] = [];
  for (let at = 0; at < unique.length; at += ID_CHUNK) {
    rows.push(
      ...(await db.select<WebhookState>(WEBHOOKS_TABLE, {
        columns: ["id", "enabled", "deletedAt"],
        where: {
          and: [
            { column: "id", op: "IN", value: unique.slice(at, at + ID_CHUNK) },
          ],
        },
      }))
    );
  }
  return rows;
}

/** A webhook still delivering: present, not deleted, and turned on. */
function stillDelivering(row: WebhookState): boolean {
  const deleted = row.deletedAt !== null && row.deletedAt !== undefined;
  return !deleted && (row.enabled === true || row.enabled === 1);
}

/**
 * Of these webhooks, those whose failures are over by the webhook's own
 * state: gone, deleted, or turned off. A later delivery that succeeds closes
 * the rest as it lands.
 */
export async function webhooksNoLongerDelivering(
  db: Pick<VersionsDbApi, "select">,
  ids: readonly string[]
): Promise<Set<string>> {
  const live = new Set(
    (await webhooksNamed(db, ids))
      .filter(stillDelivering)
      .map(row => String(row.id))
  );
  return new Set(ids.filter(id => !live.has(id)));
}

/** Each webhook not deleted, with its deliveries' page. */
async function webhookLinks(
  ids: readonly string[]
): Promise<Map<string, string>> {
  const db = reader();
  if (ids.length === 0 || db === undefined) return new Map();
  return new Map(
    (await webhooksNamed(db, ids))
      .filter(row => row.deletedAt === null || row.deletedAt === undefined)
      .map(row => [String(row.id), webhookDeliveriesPath(String(row.id))])
  );
}

export const WEBHOOK_DELIVERY_FAILED_NOTICE: OperationalNoticeKind<FailedDeliveryNoticeData> =
  defineNoticeKind<FailedDeliveryNoticeData>({
    key: "webhooks.delivery-failed",
    // A site problem: an alert, open until fixed. Not critical: a receiver
    // missed events, but nothing on the site is down because of it.
    intent: "operational",
    critical: false,
    label: "Webhook delivery failed",
    subjectType: "webhook",
    data: failedDeliveryData,
    render: (data, { grouped }) => failedDeliveryWords(data, grouped ?? 1),
    link: webhookLinks,
    // Every super admin, and everyone who may manage webhooks.
    audience: { action: "update", resource: "webhooks" },
    // Failures to one address are one row.
    group: data => data.host,
    // Fixed once the webhook is gone, deleted or turned off. Without a
    // database to ask, none: an alert is never closed on a guess.
    resolve: async ids => {
      const db = reader();
      return db === undefined
        ? new Set<string>()
        : webhooksNoLongerDelivering(db, ids);
    },
    // Its defaults: in the app, and by email at most once an hour. Declared
    // for when notice emails follow each kind's channels; until then nothing
    // emails this kind.
    channels: { inApp: true, email: true, emailTiming: "hourly" },
  });

/** The notices service, when the install has one. */
function notices(): NoticesService | undefined {
  return container.has("noticesService")
    ? container.get<NoticesService>("noticesService")
    : undefined;
}

/** A delivery that failed for good, as the delivery engine holds it. */
export interface FailedDelivery {
  id: string;
  webhookId: string;
  url: string;
  problem: DeliveryProblem;
  status?: number;
}

/**
 * What the delivery engine and the endpoint service tell the alert. Each is
 * asked after the write recording it landed, and none ever throws: a failure
 * is logged and the work goes on.
 */
export interface DeliveryFailureAlerts {
  failed(delivery: FailedDelivery): Promise<void>;
  /** A delivery to this webhook succeeded, or it was turned off or deleted. */
  fixed(webhookId: string): Promise<void>;
}

/**
 * The alerts as the installed notices service records them. Without one,
 * nothing is recorded.
 */
export function deliveryFailureAlerts(
  logger: Pick<Logger, "warn"> | undefined
): DeliveryFailureAlerts {
  return {
    async failed(delivery) {
      const service = notices();
      if (service === undefined) return;
      try {
        await service.recordForAudience({
          kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
          subjectId: delivery.webhookId,
          occurrence: delivery.id,
          data: {
            host: webhookHost(delivery.url),
            problem: delivery.problem,
            ...(delivery.status === undefined
              ? {}
              : { status: delivery.status }),
          },
          // The site's own delivery engine, not anyone's act.
          actor: null,
        });
      } catch (error) {
        logger?.warn(
          "A failed webhook delivery's alert could not be recorded",
          {
            deliveryId: delivery.id,
            webhookId: delivery.webhookId,
            error: errorForLog(error),
          }
        );
      }
    },
    async fixed(webhookId) {
      const service = notices();
      if (service === undefined) return;
      try {
        await service.resolve({
          kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
          subjectId: webhookId,
        });
      } catch (error) {
        logger?.warn(
          "A webhook's delivery failure alerts could not be closed",
          {
            webhookId,
            error: errorForLog(error),
          }
        );
      }
    },
  };
}
