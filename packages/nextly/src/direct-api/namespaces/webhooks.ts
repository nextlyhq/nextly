/**
 * Direct API `nextly.webhooks.*` — the webhook endpoints, read from server
 * code.
 *
 * The same reads as `GET /admin/api/webhooks` and `GET /admin/api/webhooks/:id`,
 * answering the same shape: each endpoint with its failing mark and the site's
 * switch-off record, never a secret. Read only; registering, changing and
 * deleting an endpoint stay with the REST routes, which a signed-in person
 * reaches.
 *
 * Checked as REST checks it, through the one decision, unless the call asks
 * for trust with `overrideAccess: true`: a call naming no `user` is refused,
 * as a REST request with no session is.
 *
 * @module direct-api/namespaces/webhooks
 */
import { container } from "../../di/container";
import { toPaginationMeta } from "../../dispatcher/helpers/service-envelope";
import { SYSTEM_READ_POLICY } from "../../domains/auth/system-write-policy";
import type { WebhookEndpointService } from "../../domains/webhooks/services/webhook-endpoint-service";
import { NextlyError } from "../../errors/nextly-error";
import type { ListResult } from "../types/shared";
import type {
  GetWebhookArgs,
  ListWebhooksArgs,
  WebhookEndpoint,
} from "../types/webhooks";

import type { NextlyContext } from "./context";
import { checkRead } from "./helpers";

/** @experimental `nextly.webhooks.*` — the webhook endpoints, read only. */
export interface WebhooksNamespace {
  /**
   * @experimental Every webhook endpoint, newest first, as `{ items, meta }`
   * on one page, as REST lists them.
   */
  list(args?: ListWebhooksArgs): Promise<ListResult<WebhookEndpoint>>;
  /**
   * @experimental One webhook endpoint, or `null` when there is no live one
   * with this id (never made, or deleted).
   */
  get(args: GetWebhookArgs): Promise<WebhookEndpoint | null>;
}

/** The endpoint service, as the registration built it. */
function service(): WebhookEndpointService {
  if (!container.has("webhookEndpointService")) {
    throw NextlyError.internal({
      logContext: { reason: "webhook-endpoint-service-unregistered" },
    });
  }
  return container.get<WebhookEndpointService>("webhookEndpointService");
}

/**
 * Build the `webhooks` namespace for a `Nextly` instance. Each read is checked
 * first, as its REST route checks it.
 */
export function createWebhooksNamespace(ctx: NextlyContext): WebhooksNamespace {
  const checked = (args: ListWebhooksArgs): Promise<unknown> =>
    checkRead(ctx.defaultConfig, args, SYSTEM_READ_POLICY.webhooks.read);
  return {
    async list(args = {}) {
      await checked(args);
      const items = await service().listEndpoints();
      return {
        items,
        meta: toPaginationMeta({
          total: items.length,
          page: 1,
          limit: items.length,
          totalPages: 1,
        }),
      };
    },
    async get(args) {
      await checked(args);
      return service().getEndpoint(args.id);
    },
  };
}
