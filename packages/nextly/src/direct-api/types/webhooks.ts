/**
 * Direct API webhook types: what `nextly.webhooks.*` takes and answers.
 *
 * @module direct-api/types/webhooks
 */
import type {
  WebhookEndpointSummary,
  WebhookFailingMark,
  WebhookSwitchedOff,
} from "../../domains/webhooks/services/webhook-endpoint-service";

import type { DirectAPIConfig } from "./shared";

/**
 * @experimental An endpoint as `nextly.webhooks.*` reads it: the same shape
 * `GET /admin/api/webhooks/:id` answers, with `failing` and `switchedOff`.
 * Never a secret or its ciphertext.
 */
export type WebhookEndpoint = WebhookEndpointSummary;

export type { WebhookFailingMark, WebhookSwitchedOff };

/**
 * @experimental Arguments for `nextly.webhooks.list()`. A call that checks
 * access needs `read-webhooks` or `update-webhooks`.
 */
export type ListWebhooksArgs = DirectAPIConfig;

/**
 * @experimental Arguments for `nextly.webhooks.get()`. A call that checks
 * access needs `read-webhooks` or `update-webhooks`.
 */
export interface GetWebhookArgs extends DirectAPIConfig {
  id: string;
}
