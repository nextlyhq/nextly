/**
 * Webhook domain — pure types.
 *
 * The public delivery contract for the durable-outbox webhook system: the
 * event envelope that ships to endpoints, the endpoint registry shape, and the
 * structured filter spec. These are storage-agnostic; the per-dialect Drizzle
 * tables (`schemas/webhooks/*`) persist them, and the delivery engine (later
 * slices) reads them back. No I/O lives here.
 *
 * @module domains/webhooks/types
 */

import type { StoredSecretEntry } from "./secret-entries";

/**
 * Canonical webhook event types, grouped by resource. Stable string ids; the
 * envelope's `specversion` (not renames) carries breaking changes. A webhook
 * subscribes to a set of these. Distinct from the internal event-bus names
 * (`document.*`, `collection.<slug>.*`); the bus -> webhook-type mapping is
 * wired in the capture slice.
 */
export const WEBHOOK_EVENT_TYPES = [
  // Entries (per collection).
  "entry.created",
  "entry.updated",
  "entry.deleted",
  "entry.published",
  "entry.unpublished",
  "entry.status_changed",
  // Singles.
  "single.updated",
  "single.published",
  "single.unpublished",
  // Media.
  "media.uploaded",
  "media.updated",
  "media.deleted",
  // Users (opt-in, sensitive; never carries password fields).
  "user.created",
  "user.deleted",
  // Forms (via plugin-form-builder).
  "form.submission.created",
  // Workflows: a part's review stage or approval changed, about its entry or Single.
  "workflow.stage_changed",
  // Releases: a release was scheduled (or rescheduled), published, stopped or
  // cancelled. Experimental, as their payload (`ReleaseWebhookEventData`) is.
  "release.scheduled",
  "release.published",
  "release.stopped",
  "release.cancelled",
  // Data runs: an import, restore, pull or push that wrote entries ended. One
  // event per run in place of the per-entry events its writes did not send.
  // Experimental, as its payload (`DataImportedWebhookEventData`) is.
  "data.imported",
] as const;

/**
 * A release event type: one per change of a release an outside tool acts on,
 * scheduled (again, for a reschedule), published, stopped or cancelled. Each
 * carries {@link ReleaseWebhookEventData}. Read off the one list above, so a
 * type cannot be a release event without being in it.
 *
 * @experimental
 */
export type ReleaseWebhookEventType = Extract<
  WebhookEventType,
  `release.${string}`
>;

/**
 * One document a release holds, as a release event names it: where it lives,
 * its id, and what the release does to it. Identifiers only, never the
 * document's content.
 *
 * @experimental
 */
export interface ReleaseWebhookDocument {
  /** `collection` for an entry of a collection, `single` for a Single. */
  kind: "collection" | "single";
  /** The collection's or Single's slug. */
  slug: string;
  id: string;
  /** The language the release changes, or null for the whole document. */
  locale: string | null;
  action: "publish" | "unpublish";
}

/**
 * Who a release event names: the person or API key who scheduled or cancelled
 * the release, or asked for Publish now; the release itself for a run at its
 * scheduled time; or the system, which stops a release.
 *
 * @experimental
 */
export type ReleaseWebhookActor =
  | { kind: "person"; id: string }
  | { kind: "apiKey"; id: string }
  | { kind: "release"; id: string }
  | { kind: "system" };

/**
 * Why a release stopped: a stable code to route on, and the same in plain
 * words.
 *
 * @experimental
 */
export interface ReleaseWebhookStopReason {
  code: "document-problem" | "not-approved" | "shares-documents";
  message: string;
}

/**
 * The `data` of a release event. Identifiers and the release's own fields
 * only: never a document's content.
 *
 * @experimental
 */
export interface ReleaseWebhookEventData {
  id: string;
  /** The release's name when the change happened. */
  name: string;
  /** `single` for a document scheduled on its own, else `release`. */
  kind: "release" | "single";
  /** The release's state after the change (a stopped release is `blocked`). */
  state: string;
  /** When the release is scheduled for, ISO-8601, or null when it never was. */
  scheduledAt: string | null;
  /** When the change happened, ISO-8601. */
  occurredAt: string;
  documents: ReleaseWebhookDocument[];
  actor: ReleaseWebhookActor;
  /** `release.stopped` only. */
  reason?: ReleaseWebhookStopReason;
  /** `release.scheduled` for a reschedule only: the time it had before. */
  previousScheduledAt?: string;
}

/**
 * How many documents a data run created and wrote over in one collection or
 * Single.
 *
 * @experimental
 */
export type DataImportedCount = {
  created: number;
  updated: number;
};

/**
 * The `data` of a `data.imported` event: the run, how it ended, and how many
 * documents it wrote in each collection and Single, by slug. Counts only,
 * never a document's content or id; a collection or Single that opts out of
 * webhooks is left out.
 *
 * @experimental
 */
export type DataImportedWebhookEventData = {
  /** The data run's id. */
  runId: string;
  /** What kind of run it was (`import`, `restore`, `pull`, ...). */
  kind: string;
  /**
   * `finished` when the run did all its work; `cancelled` when it was
   * stopped part-way, and the counts are what it wrote before it stopped.
   */
  outcome: "finished" | "cancelled";
  collections: Record<string, DataImportedCount>;
  singles: Record<string, DataImportedCount>;
};

/**
 * What a stored static header's value is replaced with when an endpoint is
 * read back.
 *
 * Static headers routinely carry a receiver credential (`Authorization`,
 * `X-API-Key`), and delivery sends them verbatim. Reading an endpoint must not
 * hand that credential to anyone allowed to look at the configuration, so the
 * names survive a read and the values do not. Writes reject this exact value,
 * so echoing a read back cannot store the placeholder as a real header.
 */
export const REDACTED_HEADER_VALUE = "<redacted>";

/**
 * Wildcard subscription token. An endpoint subscribed to this receives every
 * event type, including types added in future versions — so a "subscribe to
 * all" endpoint keeps working as the catalog grows, without a config edit. It
 * is a subscription concept only; the finer `FilterSpec` never uses it.
 */
export const WEBHOOK_EVENT_WILDCARD = "*";

/** A canonical webhook event type. */
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/**
 * A webhook event type a plugin declares, once checked as the recording
 * plugin's own. Branded so that only the declared-type check
 * (`isOwnEventType`) produces one: core's write paths keep the closed
 * {@link WebhookEventType}, and a string a plugin passes cannot reach the
 * outbox unchecked.
 */
export type PluginEventType = string & { readonly __pluginEventType: true };

/** The type a recorded event carries: one of core's, or a plugin's checked one. */
export type RecordedEventType = WebhookEventType | PluginEventType;

/**
 * What an endpoint can subscribe to: one of core's event types, a type a
 * plugin declares (`contributes.webhookEvents`, a string in the plugin's
 * namespace), or the wildcard (all-and-future). Distinct from
 * {@link WebhookEventType} because only the subscription list accepts the
 * wildcard and plugins' types. Which strings are accepted is the event-type
 * registry's to say, when a subscription is written.
 */
export type WebhookEventSubscription =
  | WebhookEventType
  | typeof WEBHOOK_EVENT_WILDCARD
  | (string & Record<never, never>);

/** Resource families an event can be about. */
export const WEBHOOK_RESOURCE_KINDS = [
  "entry",
  "single",
  "media",
  "user",
  "form",
] as const;

/** Resource families an event can be about. */
export type WebhookResourceKind = (typeof WEBHOOK_RESOURCE_KINDS)[number];

/** What triggered an event; feeds the audit trail. */
export type WebhookActorType = "user" | "apiKey" | "system";

/**
 * The resource an event is about. Modeled as a discriminated union so the
 * collection invariant is enforced by the type system: an `entry` always
 * carries its collection slug, and every other kind forbids one.
 */
/**
 * What the event is about. `locale` identifies WHICH translation changed on a
 * localized resource: the document carries that locale's values, so without it
 * an English and a German write to the same entry are indistinguishable and a
 * receiver cannot route or reconcile them. Absent when the resource stores no
 * per-locale data.
 */
export type WebhookResource =
  | { kind: "entry"; collection: string; id?: string; locale?: string }
  | {
      kind: "single" | "media" | "user" | "form";
      collection?: never;
      /**
       * The stable slug of the changed resource (e.g. the Single's slug), so a
       * receiver can route `single.updated`/`single.published` without scanning
       * for the opaque document id. Distinct from `entry.collection`: it never
       * feeds the endpoint `collections` filter (that reads `collection`), so a
       * single slug cannot be caught by a collection-scoped subscription.
       */
      slug?: string;
      id?: string;
      locale?: string;
    }
  | {
      /**
       * A release's own event (`release.*`), by the release's id. Kept out
       * of `WEBHOOK_RESOURCE_KINDS`, as a plugin's kind is, so a collection's
       * curated `emit` can never claim it. Never a
       * `collection` or `slug`: the documents it holds are in the event's
       * data, and a collection-scoped endpoint is matched against those
       * (`matchesFilter`). A release names each document's language in its
       * data and sets no `locale`; it stays optional, as on every other kind,
       * so code that adds a language to any resource still types.
       *
       * @experimental
       */
      kind: "release";
      id: string;
      collection?: never;
      slug?: never;
      locale?: string;
    }
  | {
      /**
       * A data run's own event (`data.imported`), by the run's id. Kept out
       * of `WEBHOOK_RESOURCE_KINDS`, as a release's kind is, so a
       * collection's curated `emit` can never claim it. Never a `collection`
       * or `slug`: the collections it wrote are in the event's data, and a
       * collection-scoped endpoint is matched against those
       * (`matchesFilter`).
       *
       * @experimental
       */
      kind: "run";
      id: string;
      collection?: never;
      slug?: never;
      locale?: string;
    }
  | {
      /**
       * An event a plugin recorded, of a type it declares. `plugin` is its
       * admin slug. Never a `collection`, so a collection-scoped endpoint
       * never receives one, even from a plugin slugged as a collection is.
       * `locale` is optional as on every other kind, so code that adds a
       * language to any resource still types; `ctx.webhooks.record` sets
       * none.
       */
      kind: "plugin";
      plugin: string;
      collection?: never;
      slug?: never;
      id?: string;
      locale?: string;
    };

/** Who triggered the event. */
export interface WebhookActor {
  type: WebhookActorType;
  id?: string;
}

/**
 * The event envelope delivered to endpoints. One shape for every event: thin
 * identity plus a full `data` section so any current or future filter/consumer
 * has what it needs. Modeled on Standard Webhooks / CloudEvents.
 */
export interface WebhookEvent {
  /** ULID; stable across retries; doubles as the idempotency / webhook-id key. */
  id: string;
  type: RecordedEventType;
  /** Envelope schema version; bumped only on a breaking envelope change. */
  specversion: "1";
  /** Event time (not delivery time), ISO-8601. */
  timestamp: string;
  /** Origin site (from config), for multi-endpoint disambiguation. */
  site?: string;
  resource: WebhookResource;
  /** Current state, with access-denied/secret fields already stripped. */
  data: Record<string, unknown>;
  /** Prior state on update/delete/status-change; null on create. */
  previous: Record<string, unknown> | null;
  /** Top-level keys whose value changed; drives changed-field filtering. */
  changedFields: string[];
  /**
   * Every language the change involved: the one `resource.locale` names for a
   * write in one language, every language for a publish of every language or
   * a delete. Absent on a site without languages, and on a resource kind
   * other than an entry or a Single. Additive + optional.
   *
   * @experimental
   */
  locales?: string[];
  /**
   * Whether the change moved the shared part, the fields kept the same in
   * every language. Absent where the write did not say, and where `locales`
   * is absent. Additive + optional.
   *
   * @experimental
   */
  shared?: boolean;
  actor?: WebhookActor;
  /**
   * The status delta for a lifecycle event (`entry.published` /
   * `entry.unpublished` / `entry.status_changed`). Present only on those events,
   * so a `status_changed` subscriber reads from/to directly instead of diffing
   * `data.status` against `previous.status`. `from` is null on a create-as-
   * published. Additive + optional: existing subscribers are unaffected.
   */
  statusChange?: { from: string | null; to: string };
  /**
   * Where a created entry came back from: `"trash"` on the `entry.created`
   * event of an entry restored from the trash, with its id, languages and
   * history as they were. Absent on every other event, a plain create's
   * included, so existing subscribers see nothing new.
   *
   * @experimental
   */
  restoredFrom?: "trash";
  /**
   * Whether the action this event describes succeeded.
   *
   * Absent means `success`, which is what every event recorded today is: the
   * outbox row is written inside the transaction of a change that commits, so
   * a recorded event is by construction a completed one. The field exists so
   * that a refusal — a denied publish, a rejected write — can be recorded as
   * the distinct thing it is rather than being indistinguishable from a change
   * that happened. Additive + optional: existing subscribers are unaffected.
   *
   * `success | failure | unknown` is the one outcome vocabulary the audit and
   * observability schemas agree on, and the only field NIST SP 800-53 AU-3(e)
   * requires that this envelope did not already carry.
   */
  outcome?: WebhookEventOutcome;
}

/** The outcome vocabulary shared by every audit record. */
export type WebhookEventOutcome = "success" | "failure" | "unknown";

/** What a recorded event means when it states no outcome. */
export const DEFAULT_EVENT_OUTCOME: WebhookEventOutcome = "success";

/** Lifecycle of one delivery row in the outbox ledger. */
export type DeliveryStatus =
  | "pending"
  | "processing"
  | "delivered"
  | "retrying"
  // Kept unsent while the site is held; no attempt follows until a person
  // chooses what happens to it.
  | "held"
  | "failed"
  // Kept from being sent by the site's environment (a local site, or a
  // staging site whose switch for the endpoint is off); final, the reason
  // kept as its last error.
  | "not-sent";

/**
 * Structured, extensible per-webhook filter. v1 is a plain conjunction of
 * optional constraints; a future expression filter is an additive
 * discriminated member on the same `version` column, so v1 -> v2 needs no
 * migration. Evaluated by the pure `matchesFilter`.
 */
export interface FilterSpecV1 {
  version: 1;
  /** OR across types; absent/empty = every subscribed type matches. */
  eventTypes?: WebhookEventType[];
  /** null/absent = all collections. */
  collections?: string[] | null;
  /** Fire only if any listed field changed; null/absent = no constraint. */
  changedFields?: string[] | null;
}

/** Reserved for the future expression filter (not yet evaluated). */
export interface FilterSpecExpression {
  version: 2;
  type: "expression";
  expr: string;
}

export type FilterSpec = FilterSpecV1 | FilterSpecExpression;

/**
 * The outbound endpoint registry shape (mirrors `nextly_webhooks`). Secrets are
 * never held raw: `secretHash` is the list of active-secret hashes (a list for
 * zero-downtime rotation) and `secretPrefix` is a display-only prefix. The
 * property name matches the Drizzle column so a hydrated row maps directly.
 */
export interface WebhookEndpoint {
  id: string;
  name: string;
  /**
   * The target address as stored: sealed with the site's main secret, since it
   * often carries the receiver's key. Delivery opens it to send.
   */
  url: string;
  enabled: boolean;
  /** Subscribed event types, or the wildcard for all-and-future. */
  eventTypes: WebhookEventSubscription[];
  /** Structured filter, or null for "match every subscribed type". */
  filter: FilterSpec | null;
  /** Static request headers merged into every delivery. */
  headers: Record<string, string> | null;
  /**
   * Stored signing-secret entries (list-shaped for rotation). Carried for
   * completeness; the delivery path reads and signs from its own row rather
   * than this cached copy.
   */
  secretHash: StoredSecretEntry[];
  secretPrefix: string;
  /** Reserved per-endpoint field projection; not applied yet. */
  fieldAllowlist: string[] | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}
