/**
 * Webhook DI registrations.
 *
 * Registers the shared endpoint registry and the endpoint management service the
 * REST surface resolves. Delivery, fan-out and retention are assembled by the
 * drain orchestrator; retention policy travels with the services that write
 * events (`register-collections.ts`), because a write is what makes it due.
 *
 * The registry is a shared singleton so a CRUD change through the REST surface
 * invalidates the same cache a running drain reads: without it, a per-drain
 * registry could keep delivering to a disabled endpoint until its own cache
 * expired.
 */

import { registerNoticeKind } from "../../domains/notices/notice-kinds";
import { WEBHOOK_DISABLED_NOTICE } from "../../domains/notices/webhook-disabled-notice";
import { MetaRetentionGate } from "../../domains/retention/gate";
import {
  buildRetentionRunner,
  retentionPoliciesFrom,
} from "../../domains/retention/passes";
import { WebhookFastDrainScheduler } from "../../domains/webhooks/after-drain";
import { siteWebhookRule } from "../../domains/webhooks/deliver";
import { WEBHOOK_DELIVERY_FAILED_NOTICE } from "../../domains/webhooks/delivery-failed-notice";
import type {
  RunWebhookDrainOptions,
  WebhookDrainDatabase,
} from "../../domains/webhooks/drain-runner";
import {
  WebhookEndpointRegistry,
  type WebhookEndpointReader,
} from "../../domains/webhooks/endpoint-registry";
import {
  refreshEndpointPresence,
  setEndpointPresenceRefresher,
  setWebhookAuditEnabled,
} from "../../domains/webhooks/recording-activation";
import { WebhookDeliveryQueryService } from "../../domains/webhooks/services/webhook-delivery-query-service";
import { WebhookEndpointService } from "../../domains/webhooks/services/webhook-endpoint-service";
import { awaitStartInFlight } from "../../init/start-in-flight";
import { container } from "../container";

import type { RegistrationContext } from "./types";

/**
 * How long the shared endpoint cache may serve data changed in OTHER processes
 * before reloading. This instance's own CRUD calls invalidate synchronously; the
 * TTL only bounds cross-process staleness, so a short value is enough without
 * reloading on every drain pass.
 */
const ENDPOINT_REGISTRY_TTL_MS = 30_000;

export function registerWebhookServices(ctx: RegistrationContext): void {
  const { adapter, logger } = ctx;

  // The alert a webhook delivery that failed for good raises, declared with
  // the webhooks it is about, so the Inbox can show and settle it.
  registerNoticeKind(WEBHOOK_DELIVERY_FAILED_NOTICE);
  // The alert an endpoint the site is giving up on raises: failing, then
  // disabled, one per endpoint.
  registerNoticeKind(WEBHOOK_DISABLED_NOTICE);

  container.registerSingleton<WebhookEndpointRegistry>(
    "webhookEndpointRegistry",
    () =>
      new WebhookEndpointRegistry(
        // The adapter satisfies the registry's minimal reader surface; resolve
        // it as exactly that from the container.
        container.get<WebhookEndpointReader>("adapter"),
        { ttlMs: ENDPOINT_REGISTRY_TTL_MS }
      )
  );

  // Publish the outbox recording gate inputs so the recording choke point can
  // skip events no endpoint would receive. Audit forces recording regardless;
  // endpoint presence is refreshed from the shared registry on a POOLED
  // connection (never a content transaction) after the start, on endpoint CRUD,
  // and on a stale background reload. The flag fails open until it lands.
  setWebhookAuditEnabled(ctx.config.webhookAuditEnabled ?? false);
  setEndpointPresenceRefresher(() =>
    container
      .get<WebhookEndpointRegistry>("webhookEndpointRegistry")
      // An endpoint the site switched off still counts: what it misses is
      // read from the outbox when it is turned back on.
      .hasEndpointsToRecordFor()
  );
  // The first read is begun once the start in flight, if any, has handed its
  // instance over, and then after that turn, as the other work after a start
  // is (`warm-companion-readiness`). Registration runs part way through a
  // start, and a read begun here held a pooled connection while the start's
  // own reads went on. Nothing the start does needs the flag, and an event
  // recorded before the read lands is recorded, the gate failing open, and
  // begins the read itself.
  void awaitStartInFlight()
    .then(() => new Promise<void>(resolve => setImmediate(resolve)))
    .then(refreshEndpointPresence);

  container.registerSingleton<WebhookEndpointService>(
    "webhookEndpointService",
    () =>
      new WebhookEndpointService(
        adapter,
        logger,
        // Share the one registry singleton so every CRUD mutation invalidates
        // the cache the drain reads.
        container.get<WebhookEndpointRegistry>("webhookEndpointRegistry"),
        // Whether the site has the staging switch, by its environment.
        siteWebhookRule
      )
  );

  // Read-only surface for the admin delivery log; the drain owns every write.
  container.registerSingleton<WebhookDeliveryQueryService>(
    "webhookDeliveryQueryService",
    () => new WebhookDeliveryQueryService(adapter, logger)
  );

  // Post-response drain fast path, shared by every content-write path. The
  // adapter satisfies the fan-out + delivery surfaces; resolve it as exactly
  // that. Self-gates on Next `after()` support and on there being a subscriber.
  container.registerSingleton<WebhookFastDrainScheduler>(
    "webhookFastDrainScheduler",
    () =>
      new WebhookFastDrainScheduler(
        container.get<WebhookDrainDatabase>("adapter"),
        container.get<WebhookEndpointRegistry>("webhookEndpointRegistry"),
        logger
      )
  );

  // Retention deps the drain route runs after delivery. Content writes already
  // offer a retention pass (register-collections.ts), but an install driven only
  // by the cron drain never writes on that path, so the drain must be able to
  // prune too.
  //
  // Resolved by the audit writer, which is the only trigger an installation
  // taking authentication traffic and no content writes ever reaches. It shares
  // the request-path gate with the content-write runners — the interval holds
  // whichever fires first and the others' passes are no-ops — while the drain
  // claims a separate marker, so a capped request pass cannot consume the
  // full-budget turn.
  //
  // Present whenever EITHER policy has something to prune, so an install with
  // webhook retention off and audit retention on still gets one.
  container.registerSingleton("retentionRunner", () =>
    buildRetentionRunner({
      adapter,
      ...retentionPoliciesFrom(ctx.config),
      gate: new MetaRetentionGate(adapter),
      logger,
    })
  );

  container.registerSingleton<RunWebhookDrainOptions["retention"]>(
    "webhookRetentionDeps",
    () =>
      // Built whenever EITHER policy has something to prune. Keying it on the
      // webhook policy alone made the audit trails' only full-budget trigger
      // disappear the moment an operator switched webhook retention off, which
      // is an unrelated decision: every remaining audit trigger is a request
      // path capped at a batch, so the configured budget became unreachable and
      // a busy trail could grow indefinitely.
      // Derived from the shared policy list rather than named here, so a domain
      // that gains retention reaches the SCHEDULED trigger too. Naming them by
      // hand is what left the delivery log with no full-budget pass: it was
      // swept only by writes, so an install that went quiet never swept again.
      (() => {
        // Every policy but the webhook's is carried under its own name, by
        // spreading rather than naming each: a domain that gains retention in
        // `retentionPoliciesFrom` reaches the drain without an edit here, and
        // the drain's input type refuses a domain it does not handle (pinned
        // in drain-sweeps-one-time-secrets.test.ts).
        const { webhookPolicy, ...others } = retentionPoliciesFrom(ctx.config);
        // Built whenever ANY policy has something to prune. Keying it on one
        // policy made the others' only full-budget trigger disappear the
        // moment an operator switched that one off: the audit trails, the
        // delivery log and plugins' one-purpose secrets each have a write path
        // that sweeps only while writes continue, and an install that goes
        // quiet has the drain alone.
        if (!webhookPolicy && !Object.values(others).some(Boolean)) {
          return undefined;
        }
        return {
          policy: webhookPolicy ?? undefined,
          // Carried whenever a policy exists rather than only when it prunes
          // today: whether it prunes is decided when the pass runs, so a hot
          // reload that widens an entirely-`false` policy reaches this
          // dependency instead of needing a restart.
          ...others,
          prune: { adapter, logger },
          gate: new MetaRetentionGate(adapter),
        };
      })()
  );
}
