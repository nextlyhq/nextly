/**
 * The webhook routes, and the paths reserved under them.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * A reserved path under `/webhooks`: an operation's name, not an endpoint id.
 * Endpoint ids are generated UUIDs and cannot collide with one.
 */
function parseReservedWebhookPath(
  path: "event-types" | "drain",
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/webhooks/event-types → the event types an endpoint may subscribe
  // to.
  if (path === "event-types") {
    if (httpMethod !== "GET") return null;
    return {
      service: "webhooks",
      operation: "list",
      method: "listWebhookEventTypes",
      routeParams,
    };
  }
  // GET or POST /api/webhooks/drain → run one drain pass. GET is accepted
  // because Vercel Cron triggers with a GET; the drain is idempotent, and the
  // route is authorized regardless of method.
  if (httpMethod !== "POST" && httpMethod !== "GET") return null;
  // A drain is not a CRUD OperationType, but the dispatch guard rejects a
  // route with no operation before the direct-dispatch webhooks branch runs;
  // a truthy value is required. The webhook handler dispatches on `method` and
  // does its own authorization, so this value is otherwise unused.
  return {
    service: "webhooks",
    operation: "single",
    method: "drainWebhooks",
    routeParams,
  };
}

export function parseWebhookRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/webhooks/:id/deliveries/:deliveryId → one delivery with its
  // attempt history. Handled before the one-level depth guard below, which is
  // the only two-segment route under an endpoint.
  if (
    id &&
    subresource === "deliveries" &&
    subId &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "GET") return null;
    routeParams.webhookId = id;
    routeParams.deliveryId = subId;
    return {
      service: "webhooks",
      operation: "single",
      method: "getWebhookDelivery",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/deliveries/:deliveryId/redeliver → re-arm a past
  // delivery for another attempt. Handled here (before the one-level guard)
  // because it is the deepest webhook route.
  if (
    id &&
    subresource === "deliveries" &&
    subId &&
    additionalParams.length === 1 &&
    additionalParams[0] === "redeliver"
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    routeParams.deliveryId = subId;
    return {
      service: "webhooks",
      operation: "single",
      method: "redeliverWebhookDelivery",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/secret/rotate → rotate the signing secret with an
  // overlap window (session-only). Handled before the one-level guard because
  // it nests a level under `secret`.
  if (
    id &&
    subresource === "secret" &&
    subId === "rotate" &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "rotateWebhookSecret",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/secret/expire-old → immediately retire every
  // overlapping (rotated-away) secret, leaving only the primary (session-only).
  if (
    id &&
    subresource === "secret" &&
    subId === "expire-old" &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "expireWebhookOldSecrets",
      routeParams,
    };
  }

  // POST /api/webhooks/:id/missed-events/resend and .../decline → answer the
  // offer to resend what an endpoint missed while the site had it switched
  // off (session-only).
  if (
    id &&
    subresource === "missed-events" &&
    (subId === "resend" || subId === "decline") &&
    additionalParams.length === 0
  ) {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method:
        subId === "resend"
          ? "resendMissedWebhookEvents"
          : "declineMissedWebhookEvents",
      routeParams,
    };
  }

  // Nothing else here nests further than one level, so any deeper path is not a
  // route. Without this, `/webhooks/:id/secret/anything` would still match the
  // secret branch and hand back active signing secrets.
  if (subId || additionalParams.length > 0) return null;

  // POST /api/webhooks/:id/test → send a synthetic signed ping to the endpoint
  // and report the outcome. Side-effecting (an outbound request), so it is a
  // POST and authorized like a mutation.
  if (id && subresource === "test") {
    if (httpMethod !== "POST") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "testWebhookEndpoint",
      routeParams,
    };
  }

  if (id && subresource === "deliveries") {
    // GET /api/webhooks/:id/deliveries → the endpoint's delivery log (paged).
    if (httpMethod !== "GET") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "list",
      method: "listWebhookDeliveries",
      routeParams,
    };
  }

  // The reserved paths under `/webhooks`, matched before `GET /webhooks/:id`
  // so neither is read as an endpoint id.
  if (!subresource && (id === "event-types" || id === "drain")) {
    return parseReservedWebhookPath(id, httpMethod, routeParams);
  }

  if (id && subresource === "secret") {
    // GET /api/webhooks/:id/secret → reveal active signing secrets.
    // Its own path rather than a field on the document, so the route can
    // require a stronger permission than an ordinary read.
    if (httpMethod !== "GET") return null;
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "revealWebhookSecret",
      routeParams,
    };
  }

  // Anything else below the endpoint is not a route; falling through would
  // match it as the endpoint itself.
  if (subresource) return null;

  if (!id && httpMethod === "GET") {
    // GET /api/webhooks → list every registered endpoint
    return {
      service: "webhooks",
      operation: "list",
      method: "listWebhooks",
      routeParams,
    };
  }

  if (!id && httpMethod === "POST") {
    // POST /api/webhooks → register an endpoint (session-only)
    return {
      service: "webhooks",
      operation: "create",
      method: "createWebhook",
      routeParams,
    };
  }

  if (id && httpMethod === "GET") {
    // GET /api/webhooks/:id → single endpoint, never carrying its secret
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "single",
      method: "getWebhookById",
      routeParams,
    };
  }

  if (id && httpMethod === "PATCH") {
    // PATCH /api/webhooks/:id → update, including enable/disable (session-only)
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "update",
      method: "updateWebhook",
      routeParams,
    };
  }

  if (id && httpMethod === "DELETE") {
    // DELETE /api/webhooks/:id → remove endpoint and its deliveries (session-only)
    routeParams.webhookId = id;
    return {
      service: "webhooks",
      operation: "delete",
      method: "deleteWebhook",
      routeParams,
    };
  }

  return null;
}
