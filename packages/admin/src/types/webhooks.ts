/**
 * Webhook UI types.
 *
 * These mirror the backend contract in
 * `packages/nextly/src/domains/webhooks/**` but are typed for the wire:
 * timestamps arrive as ISO strings, and no summary shape carries the signing
 * secret or a header value (header values read back redacted). The one
 * exception is `CreatedWebhook.secret`, returned exactly once on create.
 */

/**
 * An event type's id, such as `"entry.created"` or a plugin's
 * `"acme-shop.order.paid"`. Which ones exist is the server's to say: the admin
 * reads the list from `GET /webhooks/event-types` and keeps no copy of it, so
 * a type a plugin declares is offered as core's are.
 */
export type WebhookEventType = string;

/** One event type an endpoint may subscribe to, as the server lists it. */
export interface WebhookEventTypeEntry {
  type: WebhookEventType;
  /** `"core"`, or the name of the plugin that declares it. */
  owner: string;
  label?: string;
  description?: string;
}

/** Subscribe to every current and future event. Must be used alone. */
export const WEBHOOK_EVENT_WILDCARD = "*" as const;

/**
 * What an endpoint subscribes to: an event type, or the wildcard on its own.
 * Both are strings, since which types exist is the server's to say.
 */
export type WebhookEventSubscription = WebhookEventType;

/** The sentinel a redacted header value reads back as; never sent on write. */
export const REDACTED_HEADER_VALUE = "<redacted>";

/**
 * One signing secret described without revealing it. `isPrimary` marks the
 * secret new deliveries are prefixed by; `expiresAt` is when an overlapping
 * (rotated-away) secret stops signing, or null for the primary. Timestamps are
 * ISO strings on the wire.
 */
export interface WebhookSecretInfo {
  prefix: string;
  isPrimary: boolean;
  createdAt: string;
  expiresAt: string | null;
}

/**
 * Endpoint summary returned by list and get. Carries no secret or ciphertext;
 * static header values are redacted to `REDACTED_HEADER_VALUE` (names survive).
 */
export interface WebhookEndpointSummary {
  id: string;
  name: string;
  /**
   * The address's scheme, host and the start of its path. The address is
   * stored sealed and never sent back; it is changed by sending a new one.
   */
  urlPrefix: string;
  enabled: boolean;
  eventTypes: WebhookEventSubscription[];
  headers: Record<string, string> | null;
  /** Display-only prefix of the current primary signing secret. */
  secretPrefix: string;
  /** Non-sensitive lifecycle of every active signing secret, primary first. */
  secrets: WebhookSecretInfo[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Set while the endpoint is on and every delivery to it has failed for
   * twelve hours or more; `null` otherwise. The server works it out on each
   * read, so it shows even when nothing was sent since.
   */
  failing: WebhookFailingMark | null;
  /**
   * Set while the site has the endpoint disabled after a day of failing, and
   * after a person enables it until the missed events are resent or the
   * offer is declined; `null` for an endpoint the site never disabled.
   */
  switchedOff: WebhookSwitchedOff | null;
  /**
   * "Send from this staging site": whether this endpoint's deliveries go out
   * from this site, where its environment switches webhooks on one by one
   * (staging); off until a person turns it on. `null` where the site has no
   * such switch (local sends none, production every one), or absent from an
   * older server.
   */
  sendFromStaging?: boolean | null;
}

/** An endpoint marked failing. Timestamps are ISO strings on the wire. */
export interface WebhookFailingMark {
  /** The first failure of the run. */
  since: string;
  /** The earliest time the site can disable it: a day after `since`, or now. */
  switchOffAt: string;
  /** How many of its deliveries in a row have failed for good so far. */
  count: number;
}

/**
 * An endpoint the site disabled after a day of failing. Timestamps are ISO
 * strings on the wire.
 */
export interface WebhookSwitchedOff {
  /** When the site disabled it. */
  at: string;
  /** The last delivery's error, in plain words. */
  reason: string;
  /** Events it missed that can still be resent. */
  missedEvents: number;
  /**
   * When a person enabled it again, closing the window the missed events come
   * from; `null` while it is still disabled. It can stay set while a person
   * disables it again, so `enabled` says whether the offer can be answered.
   */
  until: string | null;
  /**
   * How many deliveries in a row had failed when it was disabled, while it is
   * still disabled; `null` once it was enabled, which clears the run.
   */
  failures: number | null;
  /** When that run of failures began, while it is still disabled. */
  failingSince: string | null;
}

/** What resending an endpoint's missed events queued. */
export interface ResendMissedEventsResult {
  /** How many deliveries were queued. */
  resent: number;
}

/**
 * Overlap-window presets offered when rotating a signing secret, in seconds.
 * "Expire immediately" is 0; the rest let the rotated-away secret keep signing
 * for a while so a receiver can switch over. The default matches the backend.
 */
export const WEBHOOK_ROTATION_WINDOWS: readonly [
  {
    readonly seconds: 0;
    readonly label: "Expire immediately";
  },
  {
    readonly seconds: number;
    readonly label: "24 hours";
  },
  {
    readonly seconds: number;
    readonly label: "48 hours";
  },
  {
    readonly seconds: number;
    readonly label: "7 days";
  },
  {
    readonly seconds: number;
    readonly label: "30 days";
  },
] = [
  { seconds: 0, label: "Expire immediately" },
  { seconds: 24 * 60 * 60, label: "24 hours" },
  { seconds: 48 * 60 * 60, label: "48 hours" },
  { seconds: 7 * 24 * 60 * 60, label: "7 days" },
  { seconds: 30 * 24 * 60 * 60, label: "30 days" },
] as const;

/** The default overlap window (48 hours), mirroring the backend default. */
export const WEBHOOK_ROTATION_DEFAULT_OVERLAP_SECONDS: number = 48 * 60 * 60;

export interface RotateWebhookInput {
  /** How long the rotated-away secret stays valid, in seconds. */
  overlapSeconds: number;
}

export interface CreateWebhookInput {
  name: string;
  url: string;
  eventTypes: WebhookEventSubscription[];
  enabled?: boolean;
  headers?: Record<string, string> | null;
}

/** All optional; at least one key. `headers: null` clears, `undefined` leaves. */
export interface UpdateWebhookInput {
  name?: string;
  url?: string;
  eventTypes?: WebhookEventSubscription[];
  enabled?: boolean;
  headers?: Record<string, string> | null;
  /** The staging switch; the server takes it only on a staging site. */
  sendFromStaging?: boolean;
}

/** Created endpoint plus its one-time signing secret (shown once). */
export interface CreatedWebhook {
  doc: WebhookEndpointSummary;
  secret: string;
}

/** Result of a connectivity test-ping. */
export interface WebhookTestResult {
  delivered: boolean;
  statusCode?: number;
  latencyMs: number;
  error?: string;
  responseSnippet?: string;
  /**
   * Why the site's environment kept the test from being sent, as a delivery
   * records it ("Not sent: webhooks are off on local sites"); no request was
   * made. Absent when it was sent.
   */
  notSent?: string;
}

/**
 * Lifecycle state of a delivery, mirroring the drain's status vocabulary
 * (`packages/nextly/src/domains/webhooks`). These are the only values the list
 * status filter offers.
 */
export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "processing",
  "delivered",
  "retrying",
  // Kept unsent while the site is held.
  "held",
  "failed",
  // Kept from being sent by the site's environment; the reason is its last
  // error.
  "not-sent",
] as const;

export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

/** The resource an event was about, surfaced from the joined event row. */
export interface WebhookDeliveryResource {
  kind: string;
  /** An entry's collection, or a Single's slug. Never set for kind `plugin`. */
  collection: string | null;
  /** Set only for kind `plugin`: which plugin recorded it, by admin slug. */
  plugin?: string | null;
  id: string | null;
  /** Which translation changed, for a localized resource; null otherwise. */
  locale: string | null;
}

/**
 * One recorded delivery attempt. `outcome` is free text from the engine (e.g.
 * `delivered`, `retrying`, `failed`) rather than the delivery-level status set,
 * so it is typed as a string, not `WebhookDeliveryStatus`.
 */
export interface WebhookDeliveryAttempt {
  at: string;
  outcome: string;
  statusCode?: number;
  latencyMs?: number;
  error?: string;
}

/**
 * A delivery as the log list shows it (joined to its event). Timestamps arrive
 * as ISO-8601 UTC strings: the delivery reads opt out of server-side timezone
 * rewriting so opaque captured text (errors, snippets) survives verbatim, so
 * the client renders these instants itself.
 */
export interface WebhookDeliverySummary {
  id: string;
  webhookId: string;
  eventId: string;
  eventType: string;
  resource: WebhookDeliveryResource;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  /** When the next retry is due, or null when the delivery is terminal. */
  nextAttemptAt: string | null;
  /** When the underlying event was recorded. */
  eventCreatedAt: string;
  createdAt: string;
  updatedAt: string;
}

/** A single delivery with its full attempt history and last response snippet. */
export interface WebhookDeliveryDetail extends WebhookDeliverySummary {
  attempts: WebhookDeliveryAttempt[];
  /** Truncated response body from the last attempt, or null. */
  lastResponseSnippet: string | null;
}

/** Filters and paging for a delivery list request. `page`/`limit` are 1-based. */
export interface ListDeliveriesParams {
  page?: number;
  limit?: number;
  status?: WebhookDeliveryStatus;
  eventType?: string;
}

/**
 * Summary of one manual/scheduled drain pass (the `item` of the drain mutation
 * envelope). Mirrors the backend `RunDrainResult`, which the admin cannot
 * import across the package boundary, so the two are alike by design.
 */
// fallow-ignore-next-line code-duplication
export interface RunDrainResult {
  rounds: number;
  eventsProcessed: number;
  deliveriesCreated: number;
  attempted: number;
  delivered: number;
  retried: number;
  failed: number;
  abandoned: number;
  /**
   * Rows retention removed on this pass. `events` and `deliveries` are the
   * webhook ledger; `activity` and `auth` are the audit trails, which the drain
   * prunes on their own windows; `emailDeliveries` is the email delivery log,
   * `oneTimeSecrets` plugins' expired one-purpose secrets, `previewLinks`
   * recorded preview links long past their end, `notices` notices past the
   * activity log's window, and `contentEvents` the content events of subjects
   * deleted longer ago than that. Reported separately rather than summed —
   * they are different tables answering different questions.
   */
  pruned: {
    events: number;
    deliveries: number;
    activity: number;
    auth: number;
    emailDeliveries: number;
    oneTimeSecrets: number;
    previewLinks: number;
    notices: number;
    contentEvents: number;
  };
}
