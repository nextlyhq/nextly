/**
 * `nextly webhooks list|get|test|redeliver`: the site's webhooks from the terminal, through the
 * same services the Settings › Webhooks screen and its REST routes use.
 *
 * - `webhooks list`: every webhook, with whether it is on, failing or switched off. Never a secret
 *   or a header value.
 * - `webhooks get <id>`: one webhook and its latest deliveries, each with the id
 *   `webhooks redeliver` takes.
 * - `webhooks test <id>`: one signed sample event (`webhook.ping`) to that webhook's address,
 *   out of band: no event is recorded and no delivery is queued. The site's environment decides
 *   whether it goes out, as it decides for a real delivery.
 * - `webhooks redeliver <webhook id> <delivery id>`: one past delivery made due again, with the
 *   same `webhook-id`, so a receiver that already handled it can tell. Then the drain is nudged:
 *   on the site, as its REST route nudges it; on the person's machine, by one drain run here.
 *
 * `test` and `redeliver` reach outside the site, and both offer a dry run that sends nothing.
 *
 * The run path has already judged the operation's permission (`read-webhooks`, `update-webhooks`)
 * for the acting person, through the credential they came with, before any of this runs; the
 * services are then called as the site's REST routes call them.
 *
 * @module operations/core/webhooks
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import { container } from "../../../di/container";
import type { WebhookFastDrainScheduler } from "../../../domains/webhooks/after-drain";
import {
  DRAIN_REQUEST_TIMEOUT_MS,
  type DeliverTransport,
} from "../../../domains/webhooks/deliver";
import {
  IN_PASS_DRAIN_BOUNDS,
  runWebhookDrain,
  type WebhookDrainDatabase,
} from "../../../domains/webhooks/drain-runner";
import type { WebhookEndpointRegistry } from "../../../domains/webhooks/endpoint-registry";
import type {
  WebhookDeliveryQueryService,
  WebhookDeliverySummary,
} from "../../../domains/webhooks/services/webhook-delivery-query-service";
import type {
  WebhookEndpointService,
  WebhookEndpointSummary,
} from "../../../domains/webhooks/services/webhook-endpoint-service";
import { NextlyError } from "../../../errors/nextly-error";
import {
  defineOperation,
  type Door,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";
import { LIST_PAGE_META } from "../list-page";

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** Sends a request to a webhook's address: each run sends another. */
const SENDS: OperationEffects = {
  destroys: false,
  idempotent: false,
  outside: true,
  spendsAi: false,
};

const READ_WEBHOOKS = { kind: "permission", name: "read-webhooks" } as const;
const UPDATE_WEBHOOKS = {
  kind: "permission",
  name: "update-webhooks",
} as const;

/** An ID as the site makes them. */
const ID = z.string().min(1).max(200);

/** A webhook as these commands show it: never a secret, nor a header's value. */
const WEBHOOK = z.object({
  id: z.string(),
  name: z.string(),
  /** The address up to its path: what the screen shows, never a token in the query. */
  urlPrefix: z.string(),
  enabled: z.boolean(),
  eventTypes: z.array(z.string()),
  /** Set while its deliveries keep failing: since when, and when it will be switched off. */
  failing: z
    .object({ since: z.string(), switchOffAt: z.string(), count: z.number() })
    .nullable(),
  /** Set once the site switched it off: when, why, and how many events it missed. */
  switchedOff: z
    .object({ at: z.string(), reason: z.string(), missedEvents: z.number() })
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

type Webhook = z.output<typeof WEBHOOK>;

/** A delivery as these commands show it. */
const DELIVERY = z.object({
  id: z.string(),
  webhookId: z.string(),
  eventType: z.string(),
  status: z.string(),
  attemptCount: z.number(),
  lastStatusCode: z.number().nullable(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  createdAt: z.string(),
});

type Delivery = z.output<typeof DELIVERY>;

/** How many deliveries `webhooks get` shows unless told, and the most it shows. */
const DELIVERIES_DEFAULT = 10;
const DELIVERIES_MOST = 100;

function webhookOf(endpoint: WebhookEndpointSummary): Webhook {
  return {
    id: endpoint.id,
    name: endpoint.name,
    urlPrefix: endpoint.urlPrefix,
    enabled: endpoint.enabled,
    eventTypes: [...endpoint.eventTypes],
    failing:
      endpoint.failing === null
        ? null
        : {
            since: endpoint.failing.since.toISOString(),
            switchOffAt: endpoint.failing.switchOffAt.toISOString(),
            count: endpoint.failing.count,
          },
    switchedOff:
      endpoint.switchedOff === null
        ? null
        : {
            at: endpoint.switchedOff.at.toISOString(),
            reason: endpoint.switchedOff.reason,
            missedEvents: endpoint.switchedOff.missedEvents,
          },
    createdAt: endpoint.createdAt.toISOString(),
    updatedAt: endpoint.updatedAt.toISOString(),
  };
}

function deliveryOf(delivery: WebhookDeliverySummary): Delivery {
  return {
    id: delivery.id,
    webhookId: delivery.webhookId,
    eventType: delivery.eventType,
    status: delivery.status,
    attemptCount: delivery.attemptCount,
    lastStatusCode: delivery.lastStatusCode,
    lastError: delivery.lastError,
    nextAttemptAt:
      delivery.nextAttemptAt === null
        ? null
        : delivery.nextAttemptAt.toISOString(),
    createdAt: delivery.createdAt.toISOString(),
  };
}

/** A service of the site's, as its registration built it. */
function service<T>(name: string): T {
  if (!container.has(name)) {
    throw NextlyError.internal({
      logContext: { reason: "webhooks-service-unregistered", service: name },
    });
  }
  return container.get<T>(name);
}

const endpoints = (): WebhookEndpointService =>
  service<WebhookEndpointService>("webhookEndpointService");
const deliveries = (): WebhookDeliveryQueryService =>
  service<WebhookDeliveryQueryService>("webhookDeliveryQueryService");

/** The webhook with this id, or the answer that there is no live one. */
async function webhookById(id: string): Promise<WebhookEndpointSummary> {
  const endpoint = await endpoints().getEndpoint(id);
  if (endpoint === null) {
    throw NextlyError.notFound({ logContext: { entity: "webhook", id } });
  }
  return endpoint;
}

/** One delivery of one webhook, or the answer that the webhook has no such delivery. */
async function deliveryById(
  webhookId: string,
  deliveryId: string
): Promise<WebhookDeliverySummary> {
  const delivery = await deliveries().getDelivery(webhookId, deliveryId);
  if (delivery === null) {
    throw NextlyError.notFound({
      logContext: { entity: "webhook-delivery", webhookId, deliveryId },
    });
  }
  return delivery;
}

/**
 * Nudges the drain to send what is due now, a delivery just made due among it: on the site, by
 * the after-response drain its REST routes offer, with the scheduled drain behind it; on the
 * person's machine, where nothing runs after a response, by one bounded drain run here.
 */
async function nudgeDrain(
  door: Door,
  transport: DeliverTransport | undefined
): Promise<void> {
  if (door !== "local") {
    if (container.has("webhookFastDrainScheduler")) {
      service<WebhookFastDrainScheduler>("webhookFastDrainScheduler").offer();
    }
    return;
  }
  await runWebhookDrain(
    service<WebhookDrainDatabase>("adapter"),
    service<WebhookEndpointRegistry>("webhookEndpointRegistry"),
    {
      ...IN_PASS_DRAIN_BOUNDS,
      requestTimeoutMs: DRAIN_REQUEST_TIMEOUT_MS,
      ...(transport === undefined ? {} : { transport }),
    }
  );
}

/** What a sample event's send came to, as the service reports it. */
const TEST_RESULT = z.object({
  delivered: z.boolean(),
  statusCode: z.number().optional(),
  latencyMs: z.number(),
  error: z.string().optional(),
  responseSnippet: z.string().optional(),
  /** Why the site's environment kept it from being sent; no request was made. */
  notSent: z.string().optional(),
});

/**
 * What the webhooks operations are built with: `transport` carries their requests in place of
 * the address-checked one the delivery engine uses, which is what the site always uses; a test
 * hands one that reaches a server of its own.
 */
export interface WebhooksOperationsOptions {
  readonly transport?: DeliverTransport;
}

/** The webhooks operations, sending through `options.transport` where one is given. */
export function webhooksOperations(
  options: WebhooksOperationsOptions = {}
): readonly OperationDefinition[] {
  const { transport } = options;

  const list = defineOperation({
    id: "webhooks.list",
    version: 1,
    command: ["webhooks", "list"],
    aliases: [],
    summary: "List the site's webhooks",
    description:
      "Lists every webhook of the site, newest first: its name, the start of its address, the events it is sent, whether it is on, and whether its deliveries are failing or the site switched it off. Never a secret or a header's value. Reads only. Call webhooks.get with an id for its latest deliveries.",
    input: z.object({}).strict(),
    output: z.object({ items: z.array(WEBHOOK), meta: LIST_PAGE_META }),
    level: "read",
    effects: READS,
    doors: ["local", "site"],
    permission: READ_WEBHOOKS,
    dryRun: false,
    long: false,
    examples: [{ summary: "Every webhook", input: {} }],
    exitCodes: [],
    source: { kind: "core" },
    stability: "experimental",
    run: async () => {
      const items = (await endpoints().listEndpoints()).map(webhookOf);
      // Every webhook on one page, as the site's own list answers them.
      return {
        items,
        meta: {
          limit: items.length,
          next: null,
          total: items.length,
          truncated: false,
        },
      };
    },
    text: (result, style) =>
      result.items.length === 0
        ? ["No webhooks."]
        : listText({
            items: result.items,
            columns: ["id", "name", "urlPrefix", "enabled", "createdAt"],
            page: result.meta,
            command: style.again,
            color: style.color,
          }),
  });

  const get = defineOperation({
    id: "webhooks.get",
    version: 1,
    command: ["webhooks", "get"],
    // The webhook's id is the word after the command: `nextly webhooks get <id>`.
    positional: ["id"],
    aliases: [],
    summary: "Show a webhook and its latest deliveries",
    description:
      "Reads one webhook by its id, and its latest deliveries, newest first: each with its event, its status (pending, processing, delivered, retrying, held, failed, not-sent), its attempts and its last answer. A delivery's id is what webhooks.redeliver takes. Never a secret or a header's value. Reads only.",
    input: z
      .object({
        id: ID,
        /** How many of its latest deliveries to show. */
        limit: z.number().int().min(1).max(DELIVERIES_MOST).optional(),
      })
      .strict(),
    output: z.object({
      webhook: WEBHOOK,
      deliveries: z.array(DELIVERY),
      /** How many deliveries it has in all. */
      totalDeliveries: z.number(),
    }),
    level: "read",
    effects: READS,
    doors: ["local", "site"],
    permission: READ_WEBHOOKS,
    dryRun: false,
    long: false,
    examples: [
      {
        summary: "A webhook and its latest deliveries",
        input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
      },
    ],
    exitCodes: [],
    source: { kind: "core" },
    stability: "experimental",
    run: async (_context, input) => {
      const endpoint = await webhookById(input.id);
      const page = await deliveries().listDeliveries(endpoint.id, {
        page: 1,
        limit: input.limit ?? DELIVERIES_DEFAULT,
      });
      return {
        webhook: webhookOf(endpoint),
        deliveries: page.items.map(deliveryOf),
        totalDeliveries: page.total,
      };
    },
    text: result => [
      `Webhook ${result.webhook.id} · ${result.webhook.name} · ${result.webhook.urlPrefix} · ${result.webhook.enabled ? "on" : "off"}`,
      `  Events: ${result.webhook.eventTypes.join(", ")}`,
      ...(result.webhook.switchedOff === null
        ? []
        : [
            `  Switched off by the site at ${result.webhook.switchedOff.at}: ${result.webhook.switchedOff.reason}`,
          ]),
      result.deliveries.length === 0
        ? "  No deliveries."
        : `  Latest ${result.deliveries.length} of ${result.totalDeliveries} deliveries:`,
      ...result.deliveries.map(
        delivery =>
          `    ${delivery.id} · ${delivery.eventType} · ${delivery.status} · ${delivery.attemptCount} ${delivery.attemptCount === 1 ? "attempt" : "attempts"} · ${delivery.createdAt}`
      ),
    ],
  });

  const test = defineOperation({
    id: "webhooks.test",
    version: 1,
    command: ["webhooks", "test"],
    // The webhook's id is the word after the command: `nextly webhooks test <id>`.
    positional: ["id"],
    aliases: [],
    summary: "Send one sample event to a webhook",
    description:
      "Sends one signed sample event (type webhook.ping) to one webhook's address, signed with its secrets as a real delivery is, and reports whether it was accepted, with the answer's status and the start of its body. Out of band: no event is recorded, no delivery is queued, and it works on a webhook that is off. The site's environment decides whether it goes out, as it does for a real delivery: a local site sends none, a staging site only to a webhook switched on for it, and the result then says why it was not sent. Reaches outside the site; dryRun sends nothing.",
    input: z.object({ id: ID }).strict(),
    output: TEST_RESULT,
    level: "change",
    effects: SENDS,
    doors: ["local", "site"],
    permission: UPDATE_WEBHOOKS,
    dryRun: true,
    long: false,
    examples: [
      {
        summary: "Check a webhook's receiver",
        input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
      },
    ],
    exitCodes: [],
    source: { kind: "core" },
    stability: "experimental",
    plan: async (_context, input) => {
      const endpoint = await webhookById(input.id);
      return {
        steps: [
          `Send one signed sample event (webhook.ping) to webhook ${endpoint.id} (${endpoint.name}) at ${endpoint.urlPrefix}. No event is recorded and no delivery is queued.`,
        ],
        triggers: [{ kind: "webhook", count: 1, detail: endpoint.urlPrefix }],
        target: { id: endpoint.id, urlPrefix: endpoint.urlPrefix },
      };
    },
    run: async (_context, input) =>
      endpoints().testEndpoint(
        input.id,
        transport === undefined ? undefined : { transport }
      ),
    text: result => [
      result.notSent !== undefined
        ? `Sample event not sent: ${result.notSent}`
        : result.delivered
          ? `Sample event accepted: HTTP ${result.statusCode ?? "?"} in ${result.latencyMs} ms.`
          : `Sample event not accepted: ${result.error ?? `HTTP ${result.statusCode ?? "?"}`} (${result.latencyMs} ms).`,
      ...(result.responseSnippet === undefined
        ? []
        : [`  Answer: ${result.responseSnippet}`]),
    ],
  });

  const redeliver = defineOperation({
    id: "webhooks.redeliver",
    version: 1,
    command: ["webhooks", "redeliver"],
    // The webhook's and delivery's ids are the words after the command:
    // `nextly webhooks redeliver <webhook id> <delivery id>`.
    positional: ["webhookId", "deliveryId"],
    aliases: [],
    summary: "Send a past delivery of a webhook again",
    description:
      "Sends one past delivery of a webhook again: it is made due now with a fresh set of attempts, keeping its earlier attempts in its history and its webhook-id, so a receiver that already handled it can tell. Then the site's drain sends it: on a site, right after the answer, as the webhooks screen does; on your machine, by one drain run here, which also sends any other delivery that is due. Refused while the delivery is being sent, and for a webhook that is off or deleted. Answers the delivery as it stands after. Reaches outside the site; dryRun sends nothing. webhooks.get lists a webhook's delivery ids.",
    input: z.object({ webhookId: ID, deliveryId: ID }).strict(),
    output: DELIVERY,
    level: "change",
    effects: SENDS,
    doors: ["local", "site"],
    permission: UPDATE_WEBHOOKS,
    dryRun: true,
    long: false,
    examples: [
      {
        summary: "Send a delivery again",
        input: {
          webhookId: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20",
          deliveryId: "0193c2b5-1a2b-7c3d-8e4f-5a6b7c8d9e0f",
        },
      },
    ],
    exitCodes: [],
    source: { kind: "core" },
    stability: "experimental",
    plan: async (_context, input) => {
      const delivery = await deliveryById(input.webhookId, input.deliveryId);
      return {
        steps: [
          `Send delivery ${delivery.id} (${delivery.eventType}) of webhook ${delivery.webhookId} again, with the same webhook-id, after ${delivery.attemptCount} ${delivery.attemptCount === 1 ? "attempt" : "attempts"}.`,
        ],
        triggers: [{ kind: "webhook", count: 1, detail: delivery.eventType }],
        target: {
          webhookId: delivery.webhookId,
          deliveryId: delivery.id,
          status: delivery.status,
          attemptCount: delivery.attemptCount,
        },
      };
    },
    run: async (context, input) => {
      await endpoints().redeliverDelivery(input.webhookId, input.deliveryId);
      await nudgeDrain(context.door, transport);
      return deliveryOf(await deliveryById(input.webhookId, input.deliveryId));
    },
    text: delivery => [
      `Delivery ${delivery.id} (${delivery.eventType}) sent again: ${delivery.status}${delivery.lastStatusCode === null ? "" : `, HTTP ${delivery.lastStatusCode}`}.`,
    ],
  });

  return [list, get, test, redeliver];
}

/** The webhooks operations as the site runs them, sending through the delivery engine's own transport. */
export const WEBHOOKS_OPERATIONS: readonly OperationDefinition[] =
  webhooksOperations();
