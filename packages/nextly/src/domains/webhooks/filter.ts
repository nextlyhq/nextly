/**
 * Webhook domain — filter matching (pure).
 *
 * `matchesFilter` decides whether one endpoint's filter accepts one envelope.
 * Run at fan-out time for every (envelope, endpoint) pair, so it stays a small
 * allocation-free predicate.
 *
 * @module domains/webhooks/filter
 */

import { WEBHOOK_EVENT_WILDCARD } from "./types";
import type {
  FilterSpec,
  RecordedEventType,
  WebhookEvent,
  WebhookEventSubscription,
} from "./types";

/**
 * Whether an endpoint's subscription list accepts a concrete event type.
 *
 * The wildcard matches every type (including future ones); otherwise the type
 * must be listed explicitly. Kept here with the other pure matching predicates
 * so fan-out and any future caller share one definition.
 */
export function matchesSubscribedTypes(
  subscriptions: readonly WebhookEventSubscription[],
  type: RecordedEventType
): boolean {
  return (
    subscriptions.includes(WEBHOOK_EVENT_WILDCARD) ||
    subscriptions.includes(type)
  );
}

/**
 * Whether an event is about one of `collections`.
 *
 * An event about one document is when its collection is listed. A release's
 * own event is about every document the release holds, so it is when at least
 * one of them is an entry of a listed collection: an endpoint limited to
 * collections hears of a release that changes something it watches, and of no
 * other. A Single in a release never matches, as a Single's own event never
 * does. A data run's own event is about every collection it wrote, so it is
 * when one of them is listed: such an endpoint heard of each entry the run
 * would otherwise have announced, and hears of the run in their place.
 */
function inCollections(
  envelope: WebhookEvent,
  collections: readonly string[]
): boolean {
  if (envelope.resource.kind === "run") {
    return runWroteOneOf(envelope.data, collections);
  }
  if (envelope.resource.kind === "release") {
    // Read off a stored envelope, which may not be the shape written: data
    // that is not an object names no documents rather than throwing, which
    // would leave the event waiting for fan-out for good.
    const data: unknown = envelope.data;
    if (typeof data !== "object" || data === null) return false;
    const documents: unknown = (data as { documents?: unknown }).documents;
    return (
      Array.isArray(documents) &&
      documents.some((document: unknown) => {
        // Each entry checked, not trusted, for the same reason.
        if (typeof document !== "object" || document === null) return false;
        const { kind, slug } = document as { kind?: unknown; slug?: unknown };
        return (
          kind === "collection" &&
          typeof slug === "string" &&
          collections.includes(slug)
        );
      })
    );
  }
  const collection = envelope.resource.collection;
  return collection !== undefined && collections.includes(collection);
}

/**
 * Whether a data run's event names one of `collections` among those it
 * wrote. Read off a stored envelope, which may not be the shape written: data
 * whose `collections` is not an object names none rather than throwing,
 * which would leave the event waiting for fan-out for good.
 */
function runWroteOneOf(data: unknown, collections: readonly string[]): boolean {
  if (typeof data !== "object" || data === null) return false;
  const written: unknown = (data as { collections?: unknown }).collections;
  if (typeof written !== "object" || written === null) return false;
  return collections.some(slug => Object.hasOwn(written, slug));
}

/**
 * Whether `filter` accepts `envelope`.
 *
 * A null/undefined filter matches everything (the endpoint's subscribed event
 * types are enforced separately at fan-out). For the v1 spec, all present
 * constraints must hold (a conjunction):
 * - `eventTypes`: OR across the listed types; absent/empty = any type.
 * - `collections`: envelope's collection must be listed (for a release's
 *   event, one of its documents' collections); null/absent = all.
 * - `changedFields`: at least one listed field must appear in the envelope's
 *   `changedFields`; null/absent = no constraint.
 *
 * An unknown/unsupported filter version fails closed (returns false): we never
 * deliver against a filter we cannot evaluate.
 */
export function matchesFilter(
  filter: FilterSpec | null | undefined,
  envelope: WebhookEvent
): boolean {
  if (filter == null) return true;
  if (filter.version !== 1) return false;

  const { eventTypes, collections, changedFields } = filter;

  if (
    eventTypes != null &&
    eventTypes.length > 0 &&
    !eventTypes.some(type => type === envelope.type)
  ) {
    return false;
  }

  if (collections != null && collections.length > 0) {
    if (!inCollections(envelope, collections)) return false;
  }

  if (changedFields != null && changedFields.length > 0) {
    const changed = new Set(envelope.changedFields);
    if (!changedFields.some(f => changed.has(f))) return false;
  }

  return true;
}
