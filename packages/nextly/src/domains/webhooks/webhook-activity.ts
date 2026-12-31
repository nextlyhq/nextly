/**
 * What a change to a webhook endpoint records about itself.
 *
 * An endpoint is where the site sends its data, so who pointed it somewhere,
 * switched it off or on, or turned its secret over is the question its trail
 * exists to answer. The site switching off an endpoint that kept failing is
 * recorded too, as the System: "who turned this off?" is asked most when no
 * person did.
 *
 * Every row is written in the transaction of the change it records, so it
 * commits with it and a change rolled back leaves none.
 *
 * **Names, never values.** A row names the endpoint and the fields that moved.
 * Never its address, which can carry a token, a header's value, a secret, or
 * an error's text, which can name a host. A person switching it off or on is
 * the one value kept, its before and after (the short list of safe settings).
 *
 * @module domains/webhooks/webhook-activity
 */

import type { RequestActor } from "../../auth/request-actor";
import type { RecordedActivityAction } from "../../services/dashboard/activity-log-service";
import { drizzleHandleOf } from "../../shared/lib/drizzle-handle-of";
import { recordSettingsActivity } from "../audit/record-settings-activity";
import type { SafeValueChanges } from "../audit/safe-values";

/**
 * The activity-log `collection` these rows are filed under: the resource the
 * webhook routes are authorized with, so `read-webhooks` reads them.
 */
export const WEBHOOK_ACTIVITY_COLLECTION = "webhooks";

/** What happened to an endpoint beyond a plain change of its fields. */
export type WebhookOperation =
  | "switched-off"
  | "switched-on"
  | "missed-resent"
  | "missed-declined"
  | "secret-rotated"
  | "old-secrets-expired";

/** One recorded change to an endpoint. */
export interface WebhookActivityInput {
  /** What was done to the endpoint; never `run`, a system run's own action. */
  action: RecordedActivityAction;
  webhookId: string;
  /** The endpoint's name at the time of the change. Never its address. */
  name: string;
  /** The names of the fields the change moved. */
  changedFields?: readonly string[];
  operation?: WebhookOperation;
  /** For the site's switch-off: the failures in a row that ended it. */
  failures?: number;
  /** For the site's switch-off: the last answer's HTTP status, if any came. */
  status?: number;
  /** For a resend: how many missed events were queued again. */
  resent?: number;
  /** A person's switch off or on: `enabled` before and after. */
  values?: SafeValueChanges;
  /** Who made the change; absent for the site's own switch-off. */
  actor?: RequestActor | null;
  /** The site switched the endpoint off by itself. */
  bySite?: true;
}

/**
 * Record one change to an endpoint in `tx`, the change's transaction. A
 * failure to write the row fails the change.
 */
export async function recordWebhookChange(
  tx: unknown,
  input: WebhookActivityInput
): Promise<void> {
  const metadata: Record<string, unknown> = {};
  if (input.operation !== undefined) metadata.operation = input.operation;
  if (input.failures !== undefined) metadata.failures = input.failures;
  if (input.status !== undefined) metadata.status = input.status;
  if (input.resent !== undefined) metadata.resent = input.resent;
  await recordSettingsActivity(
    {
      action: input.action,
      collection: WEBHOOK_ACTIVITY_COLLECTION,
      entityId: input.webhookId,
      entityTitle: input.name,
      ...(input.changedFields ? { changedFields: input.changedFields } : {}),
      metadata,
      ...(input.values ? { values: input.values } : {}),
      actor: input.actor,
      ...(input.bySite ? { bySite: true as const } : {}),
    },
    { tx: drizzleHandleOf(tx) }
  );
}
