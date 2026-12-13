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
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import type { Logger } from "../../services/shared";
import { storedInstant } from "../auth/api-key-expiry-notice";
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

/** The deliveries table, as the adapter names it. */
const DELIVERIES_TABLE = "nextly_webhook_deliveries";

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/** Why a delivery failed for good, in the alert's fixed words. */
const DELIVERY_PROBLEMS = [
  "rejected",
  "exhausted",
  "blocked-address",
  "no-signing-secret",
  "unreadable-signing-secret",
  "unreadable-address",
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
    case "unreadable-address":
      return "the webhook's address could not be read on this server";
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

/**
 * A webhook still delivering: present, not deleted, and turned on. The one
 * answer to it, asked by the delivery engine too before it raises an alert.
 */
export function stillDelivering(
  row: Pick<WebhookState, "enabled" | "deletedAt">
): boolean {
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
  /** The address's scheme, host and start of path; never the address. */
  urlPrefix: string;
  problem: DeliveryProblem;
  status?: number;
  /** When the failure was recorded. */
  failedAt: Date;
}

/**
 * One failure of a delivery, as the alert's occurrence. A redelivery runs the
 * same delivery again, so the delivery alone would name its second failure as
 * the first, and an alert already fixed would stay fixed: each failure is its
 * own item, named by the delivery and when it failed.
 */
export function deliveryFailureOccurrence(
  delivery: Pick<FailedDelivery, "id" | "failedAt">
): string {
  return `${delivery.id}@${delivery.failedAt.toISOString()}`;
}

/**
 * When one failure item happened, read back from its name; an item whose
 * name carries no readable time is treated as old, so it is never left open
 * by a boundary it cannot be compared with.
 */
function failedAtOf(occurrence: string): number {
  const at = Date.parse(occurrence.slice(occurrence.lastIndexOf("@") + 1));
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/**
 * The open failure items of this webhook that `keep` accepts: read through
 * the notices' subject index, since an item is named by its delivery and when
 * it failed.
 */
async function openFailures(
  db: Pick<VersionsDbApi, "select">,
  webhookId: string,
  keep: (occurrence: string) => boolean
): Promise<string[]> {
  const rows = await db.select<{ occurrence: unknown }>(NOTICES_TABLE, {
    columns: ["occurrence"],
    where: {
      and: [
        { column: "subjectType", op: "=", value: "webhook" },
        { column: "subjectId", op: "=", value: webhookId },
        {
          column: "kind",
          op: "=",
          value: WEBHOOK_DELIVERY_FAILED_NOTICE.key,
        },
        { column: "resolvedAt", op: "IS NULL" },
      ],
    },
  });
  return [...new Set(rows.map(row => String(row.occurrence)).filter(keep))];
}

/**
 * The earliest a stored delivery time can stand for, in milliseconds.
 * PostgreSQL keeps the milliseconds written. SQLite and MySQL keep whole
 * seconds: SQLite cuts the rest off, MySQL rounds it, so a whole second may
 * stand for an instant up to half a second before it. A whole second is read
 * as that earliest instant, so a failure is never closed by a delivery that
 * may have arrived before it.
 */
function earliestStoredInstant(stored: Date): number {
  const at = stored.getTime();
  return at % 1000 === 0 ? at - 500 : at;
}

/**
 * Whether a delivery to this webhook arrived at or after `failedAt`, the same
 * boundary {@link DeliveryFailureAlerts.fixed} closes by. Read from the
 * webhook's latest delivered row, whose `updated_at` the delivery engine
 * stamps with the time it arrived.
 */
async function deliveredSince(
  db: Pick<VersionsDbApi, "select">,
  webhookId: string,
  failedAt: Date
): Promise<boolean> {
  const [latest] = await db.select<{ updatedAt: unknown }>(DELIVERIES_TABLE, {
    columns: ["updatedAt"],
    where: {
      and: [
        { column: "webhookId", op: "=", value: webhookId },
        { column: "status", op: "=", value: "delivered" },
      ],
    },
    orderBy: [{ column: "updatedAt", direction: "desc" }],
    limit: 1,
  });
  const arrived = storedInstant(latest?.updatedAt);
  return (
    arrived !== null && earliestStoredInstant(arrived) >= failedAt.getTime()
  );
}

/** Close one failure item of this webhook. */
async function closeFailure(
  service: NoticesService,
  webhookId: string,
  occurrence: string
): Promise<void> {
  await service.resolve({
    kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
    subjectId: webhookId,
    occurrence,
  });
}

/**
 * The open failure items of one delivery of this webhook, as they stand
 * before it is sent again: the ones its redelivery acts on. Read before the
 * delivery is made runnable, so a failure of the redelivery itself is never
 * among them. Never throws: a failed read is logged and acts on nothing.
 */
export async function openFailuresOfDelivery(
  webhookId: string,
  deliveryId: string,
  logger: Pick<Logger, "warn"> | undefined
): Promise<string[]> {
  try {
    const db = reader();
    if (db === undefined) return [];
    // Matched whole: "d10@…" is not a failure of "d1".
    const prefix = `${deliveryId}@`;
    return await openFailures(db, webhookId, occurrence =>
      occurrence.startsWith(prefix)
    );
  } catch (error) {
    logger?.warn(
      "A redelivered delivery's open failure alerts could not be read",
      { webhookId, deliveryId, error: errorForLog(error) }
    );
    return [];
  }
}

/**
 * What the delivery engine and the endpoint service tell the alert. Each is
 * asked after the write recording it landed, and none ever throws: a failure
 * is logged and the work goes on.
 */
export interface DeliveryFailureAlerts {
  /**
   * A delivery failed for good: its alert is recorded, and closed at once
   * when a delivery to the webhook has arrived since it failed.
   */
  failed(delivery: FailedDelivery): Promise<void>;
  /**
   * A delivery to this webhook succeeded at `deliveredAt`, fixing the
   * failures recorded by then; or, with no time, it was turned off or
   * deleted, fixing all of them.
   */
  fixed(webhookId: string, deliveredAt?: Date): Promise<void>;
  /**
   * A person asked for this delivery to be sent again: acting on its alert,
   * so the open failures found before it was re-armed (`occurrences`, from
   * {@link openFailuresOfDelivery}) are fixed, and a new failure is a new
   * alert.
   */
  redelivered(
    webhookId: string,
    deliveryId: string,
    occurrences: readonly string[]
  ): Promise<void>;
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
      const occurrence = deliveryFailureOccurrence(delivery);
      let service: NoticesService | undefined;
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the caller.
        service = notices();
        if (service === undefined) return;
        await service.recordForAudience({
          kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
          subjectId: delivery.webhookId,
          occurrence,
          data: {
            host: webhookHost(delivery.urlPrefix),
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
        return;
      }
      // Asked after the alert is recorded, never before: a delivery that
      // arrives between this failure's final write and the recording closes
      // only the alerts it finds open, and this one was not yet there. The
      // delivery writes its row before it looks, and this looks after it
      // writes, so whichever runs second sees the other.
      try {
        const db = reader();
        if (db === undefined) return;
        if (await deliveredSince(db, delivery.webhookId, delivery.failedAt)) {
          await closeFailure(service, delivery.webhookId, occurrence);
        }
      } catch (error) {
        // Not known to be fixed, so the alert stays open.
        logger?.warn(
          "A failed webhook delivery's alert could not be checked against a later delivery",
          {
            deliveryId: delivery.id,
            webhookId: delivery.webhookId,
            error: errorForLog(error),
          }
        );
      }
    },
    async fixed(webhookId, deliveredAt) {
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the caller.
        const service = notices();
        if (service === undefined) return;
        if (deliveredAt === undefined) {
          await service.resolve({
            kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
            subjectId: webhookId,
          });
          return;
        }
        // A delivery that arrived fixes only the failures recorded by its
        // time: another delivery can fail, and record its alert, between this
        // one landing and this call.
        const db = reader();
        if (db === undefined) return;
        const until = deliveredAt.getTime();
        for (const occurrence of await openFailures(
          db,
          webhookId,
          occurrence => failedAtOf(occurrence) <= until
        )) {
          await closeFailure(service, webhookId, occurrence);
        }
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
    async redelivered(webhookId, deliveryId, occurrences) {
      try {
        const service = notices();
        if (service === undefined) return;
        // Only the items found before the re-arm: by now the delivery may
        // have failed again and recorded a new one, which stays open.
        for (const occurrence of occurrences) {
          await closeFailure(service, webhookId, occurrence);
        }
      } catch (error) {
        logger?.warn(
          "A redelivered delivery's failure alert could not be closed",
          { webhookId, deliveryId, error: errorForLog(error) }
        );
      }
    },
  };
}
