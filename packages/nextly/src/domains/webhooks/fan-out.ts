/**
 * Webhook domain — fan-out (events to delivery rows).
 *
 * The drain's first phase. `recordEvent` writes only the durable event; this
 * turns each un-fanned event into per-endpoint `nextly_webhook_deliveries`
 * rows. Splitting fan-out out of the content transaction is the transactional
 * outbox pattern: content writes never touch the webhook registry, so a webhook
 * being created, disabled, or deleted can never fail an unrelated content write.
 *
 * Fan-out is idempotent under concurrent drains: each event is fanned out in
 * its own transaction that reads the deliveries already present and inserts only
 * the missing ones, and the unique `(webhook_id, event_id)` index is the hard
 * backstop. If two drains race the same event, the loser's transaction rolls
 * back and the event is simply retried on the next pass. An event with no
 * matching endpoint is still marked fanned out (it needs no delivery).
 *
 * @module domains/webhooks/fan-out
 */

import type {
  SelectOptions,
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import { storedInstant } from "../auth/api-key-expiry-notice";

import { ENDPOINT_OFF_ERROR } from "./delivery-policy";
import type { DeliveryRowsWriter } from "./failure-run";
import { matchesFilter, matchesSubscribedTypes } from "./filter";
import { WEBHOOK_EVENT_WILDCARD } from "./types";
import type { WebhookEndpoint, WebhookEvent } from "./types";

/** Default number of un-fanned events a single `fanOutDueEvents` call claims. */
const DEFAULT_FANOUT_BATCH = 100;
/**
 * Rows per delivery INSERT. A delivery row binds ~8 parameters and SQLite caps
 * a statement at 999 bind parameters, so chunk well under every dialect's limit.
 */
const DELIVERY_INSERT_CHUNK = 100;

/**
 * The endpoints that should receive an event: enabled, subscribed to the
 * event's type, created no later than the event, and passing the endpoint's
 * filter. Pure.
 *
 * The `createdAt <= event time` guard gives standard webhook semantics — an
 * endpoint receives only events that occurred after it was created — and makes
 * fan-out deterministic regardless of drain lag: a webhook created after an
 * event but before the drain runs must not receive that backlog event.
 */
export function selectDeliveryTargets(
  endpoints: readonly WebhookEndpoint[],
  envelope: WebhookEvent
): WebhookEndpoint[] {
  const eventTime = Date.parse(envelope.timestamp);
  return endpoints.filter(
    e =>
      e.enabled &&
      matchesSubscribedTypes(e.eventTypes, envelope.type) &&
      // Fail closed on an unparseable timestamp: never deliver an event we
      // can't place relative to the subscription cutoff. (The fan-out path
      // rejects such events upstream as poison; this guards direct callers.)
      Number.isFinite(eventTime) &&
      e.createdAt.getTime() <= eventTime &&
      matchesFilter(e.filter, envelope)
  );
}

/** The transaction surface `fanOutDueEvents` needs (subset of the adapter tx). */
export interface FanOutTx {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  insertMany<T = unknown>(
    table: string,
    data: Record<string, unknown>[]
  ): Promise<T[]>;
  update<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    where: { and: Array<{ column: string; op: string; value: unknown }> }
  ): Promise<T[]>;
}

/** The database surface `fanOutDueEvents` needs (satisfied by the adapter). */
export interface FanOutDatabase {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  transaction<T>(fn: (tx: FanOutTx) => Promise<T>): Promise<T>;
}

/** Minimal logger surface; fan-out only warns on a deferred event. */
export interface FanOutLogger {
  warn(message: string, context?: unknown): void;
}

export interface FanOutDeps {
  db: FanOutDatabase;
  /** Loads the enabled endpoints once per pass (e.g. a `WebhookEndpointRegistry`). */
  loadEndpoints: () => Promise<readonly WebhookEndpoint[]>;
  /** Max events to claim this pass. Defaults to 100. */
  batchSize?: number;
  /** Clock; injectable for deterministic tests. */
  now?: () => Date;
  /** Delivery id generator; injectable for deterministic tests. */
  newId?: () => string;
  logger?: FanOutLogger;
}

export interface FanOutResult {
  /** Events marked fanned out this pass. */
  eventsProcessed: number;
  /** Delivery rows inserted this pass. */
  deliveriesCreated: number;
}

/** Raw `nextly_events` row shape this module reads (camelCased by Drizzle). */
interface EventRow {
  id: string;
  payload: unknown;
}

/**
 * Parse the stored envelope, tolerating both a JSON string and a parsed object,
 * and structurally validate every field matching relies on. An object missing
 * `type`/`resource`, or whose `changedFields` is not an array, would otherwise
 * throw inside `matchesFilter` (which does `new Set(envelope.changedFields)`);
 * returning null routes it through the same skip-and-log path so a corrupt row
 * can never throw and stall the batch.
 */
function parseEnvelope(payload: unknown): WebhookEvent | null {
  let value: unknown = payload;
  if (typeof payload === "string") {
    try {
      value = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (value == null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.type !== "string") return null;
  if (typeof record.resource !== "object" || record.resource === null) {
    return null;
  }
  if (!Array.isArray(record.changedFields)) return null;
  // timestamp drives the pre-subscription cutoff in selectDeliveryTargets, so a
  // missing/unparseable one is poison rather than something to silently bypass.
  if (
    typeof record.timestamp !== "string" ||
    !Number.isFinite(Date.parse(record.timestamp))
  ) {
    return null;
  }
  return value as WebhookEvent;
}

/** Build a fresh, due-immediately delivery row (snake_case columns). */
function deliveryRow(
  id: string,
  webhookId: string,
  eventId: string,
  now: Date
): Record<string, unknown> {
  return {
    id,
    webhook_id: webhookId,
    event_id: eventId,
    status: "pending",
    attempt_count: 0,
    // Due immediately; the delivery phase claims rows whose next_attempt_at <= now.
    next_attempt_at: now,
    created_at: now,
    updated_at: now,
  };
}

/**
 * Claim a batch of un-fanned events and turn each into delivery rows. Returns
 * how many events were processed and delivery rows created. Bounded work per
 * call (one batch); the caller loops until a pass processes nothing.
 */
export async function fanOutDueEvents(deps: FanOutDeps): Promise<FanOutResult> {
  const batchSize = deps.batchSize ?? DEFAULT_FANOUT_BATCH;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());

  // WHERE/orderBy columns are the Drizzle JS property names (camelCase); the
  // adapter resolves them via getColumns, not the SQL column names.
  const events = await deps.db.select<EventRow>("nextly_events", {
    where: { and: [{ column: "fannedOutAt", op: "IS NULL", value: null }] },
    orderBy: [{ column: "createdAt", direction: "asc" }],
    limit: batchSize,
  });
  if (events.length === 0) {
    return { eventsProcessed: 0, deliveriesCreated: 0 };
  }

  const endpoints = await deps.loadEndpoints();

  let eventsProcessed = 0;
  let deliveriesCreated = 0;

  for (const event of events) {
    const envelope = parseEnvelope(event.payload);
    if (!envelope) {
      // An unparseable/invalid payload is a data-integrity anomaly (recordEvent
      // always writes a valid envelope). It can never be delivered, so mark it
      // fanned out to guarantee forward progress: leaving it un-fanned would let
      // one corrupt row at the head of the queue stall every event behind it
      // forever. Log loudly so it is not silently dropped; a durable
      // dead-letter table is a follow-up.
      deps.logger?.warn(
        `webhook fan-out marking event ${event.id} fanned out (undeliverable: unparseable/invalid payload)`
      );
      try {
        await deps.db.transaction(async tx => {
          await tx.update(
            "nextly_events",
            { fanned_out_at: now() },
            { and: [{ column: "id", op: "=", value: event.id }] }
          );
        });
        eventsProcessed += 1;
      } catch (err) {
        // Could not mark it; it will be retried next pass. Do not abort.
        deps.logger?.warn(
          `webhook fan-out could not mark poison event ${event.id}`,
          err
        );
      }
      continue;
    }

    try {
      // Inside the try so a matching throw (e.g. a structurally-odd envelope)
      // is caught per-event and never aborts the whole batch.
      const targets = selectDeliveryTargets(endpoints, envelope);
      const created = await deps.db.transaction(async tx => {
        let inserted = 0;
        if (targets.length > 0) {
          // Skip endpoints already delivered-to for this event so a retry (or a
          // racing drain that got here first) does not hit the unique index.
          const existing = await tx.select<{ webhookId: string }>(
            "nextly_webhook_deliveries",
            {
              where: { and: [{ column: "eventId", op: "=", value: event.id }] },
            }
          );
          const existingIds = new Set(existing.map(r => r.webhookId));
          const fresh = targets.filter(t => !existingIds.has(t.id));
          const rows = fresh.map(t =>
            deliveryRow(newId(), t.id, event.id, now())
          );
          for (let i = 0; i < rows.length; i += DELIVERY_INSERT_CHUNK) {
            await tx.insertMany(
              "nextly_webhook_deliveries",
              rows.slice(i, i + DELIVERY_INSERT_CHUNK)
            );
          }
          inserted = rows.length;
        }
        // Mark fanned out even with zero targets: the event needs no delivery
        // and must not be reconsidered on the next pass.
        await tx.update(
          "nextly_events",
          { fanned_out_at: now() },
          { and: [{ column: "id", op: "=", value: event.id }] }
        );
        return inserted;
      });
      eventsProcessed += 1;
      deliveriesCreated += created;
    } catch (err) {
      // A concurrent drain likely fanned this event out first (unique-index
      // conflict) or a transient DB error occurred; the transaction rolled back,
      // so fanned_out_at stays NULL and the next pass retries. Do not abort the
      // rest of the batch.
      deps.logger?.warn(`webhook fan-out deferred for event ${event.id}`, err);
    }
  }

  return { eventsProcessed, deliveriesCreated };
}

/** Events read per statement while missed events are worked out. */
const MISSED_EVENTS_PAGE = 500;
/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/**
 * The time an endpoint switched off by the site missed events in: from its
 * switch-off, until it was turned back on (`null` while it is still off).
 */
export interface MissedEventsWindow {
  from: Date;
  until: Date | null;
}

/** The reads missed events need (satisfied by the adapter and its transaction). */
export interface MissedEventsReader {
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
}

/**
 * One event an endpoint missed: by id, and the delivery row that was ended
 * because the endpoint was off, where there is one. A resend sends that row
 * again; an event with none gets a new one.
 */
export interface MissedEvent {
  eventId: string;
  deliveryId: string | null;
}

/** A delivery of a page's events to the endpoint, as missed events read it. */
interface EndedDelivery {
  id: string;
  eventId: string;
  status: string;
  lastError: string | null;
  updatedAt: unknown;
}

/**
 * Whether this delivery was ended because the endpoint was off, inside the
 * window: failed with the disabled reason no earlier than the switch-off and,
 * once it was turned back on, no later than that.
 */
function endedWhileOff(
  row: Pick<EndedDelivery, "status" | "lastError" | "updatedAt">,
  window: MissedEventsWindow
): boolean {
  if (row.status !== "failed" || row.lastError !== ENDPOINT_OFF_ERROR) {
    return false;
  }
  const at = storedInstant(row.updatedAt);
  return (
    at !== null &&
    at.getTime() >= window.from.getTime() &&
    (window.until === null || at.getTime() <= window.until.getTime())
  );
}

/**
 * The events an endpoint switched off by the site missed: the one definition
 * the missed count, the resend offer and the resend itself read.
 *
 * Two kinds, both still in the outbox (so within their retention):
 *
 * - a delivery to it that was ended because it was off, in the window: one
 *   queued or retrying when it was switched off, or one a fan-out that read
 *   the endpoints before the switch-off made afterwards;
 * - an event with no delivery to it at all, fanned out (or still to be) from
 *   the switch-off on and, once it was turned back on, fanned out no later
 *   than that, which its subscription and filter match. Fan-out passes over
 *   an endpoint that is off, so such an event is one it would have received.
 *
 * The window's edges are judged by the delivery rows and the fan-out time,
 * never by when an event was recorded: an event recorded before the
 * switch-off but fanned out after it was missed, and one fanned out after the
 * endpoint was turned back on got an ordinary delivery.
 *
 * The events are read page by page in the order (created, id), narrowed in
 * the database to the endpoint's event types; only an endpoint with a filter
 * has each payload read to apply it.
 */
export async function missedEvents(
  db: MissedEventsReader,
  endpoint: WebhookEndpoint,
  window: MissedEventsWindow
): Promise<MissedEvent[]> {
  const missed = new Map<string, MissedEvent>();
  for (const event of await deliveriesEndedWhileOff(db, endpoint.id, window)) {
    missed.set(event.eventId, event);
  }
  for (const eventId of await undeliveredWindowEvents(db, endpoint, window)) {
    missed.set(eventId, { eventId, deliveryId: null });
  }
  return [...missed.values()];
}

/** The endpoint's deliveries ended because it was off, inside the window. */
async function deliveriesEndedWhileOff(
  db: MissedEventsReader,
  webhookId: string,
  window: MissedEventsWindow
): Promise<MissedEvent[]> {
  const rows = await db.select<EndedDelivery>("nextly_webhook_deliveries", {
    columns: ["id", "eventId", "status", "lastError", "updatedAt"],
    where: {
      and: [
        { column: "webhookId", op: "=", value: webhookId },
        { column: "status", op: "=", value: "failed" },
        { column: "lastError", op: "=", value: ENDPOINT_OFF_ERROR },
      ],
    },
  });
  return rows
    .filter(row => endedWhileOff(row, window))
    .map(row => ({ eventId: String(row.eventId), deliveryId: String(row.id) }));
}

/** Where a key in the (created, id) order lies: the last event of a page. */
interface EventKey {
  createdAt: Date;
  id: string;
}

/**
 * The window's events the endpoint could have received, narrowed in the
 * database: fanned out (or still to be) from the switch-off on and, once it
 * was turned back on, no later than that; recorded no earlier than the
 * endpoint; of its event types; after `after` in the (created, id) order.
 */
function windowEventsWhere(
  endpoint: WebhookEndpoint,
  window: MissedEventsWindow,
  types: readonly string[] | null,
  after: EventKey | null
): WhereClause {
  const conditions: Array<WhereClause | WhereCondition> = [
    {
      or: [
        { column: "createdAt", op: ">=", value: window.from },
        { column: "fannedOutAt", op: ">=", value: window.from },
      ],
    },
    // Fan-out never sends an endpoint an event from before it.
    { column: "createdAt", op: ">=", value: endpoint.createdAt },
  ];
  if (window.until !== null) {
    // Recorded or fanned out by the time it was turned back on. One recorded
    // while it was off but fanned out after, by a pass that read it as off,
    // got no delivery and is missed; one that got an ordinary delivery is
    // left out by that delivery, whichever came first.
    conditions.push({
      or: [
        { column: "createdAt", op: "<=", value: window.until },
        { column: "fannedOutAt", op: "<=", value: window.until },
      ],
    });
  }
  if (types !== null) {
    conditions.push({ column: "type", op: "IN", value: [...types] });
  }
  if (after !== null) {
    conditions.push({
      or: [
        { column: "createdAt", op: ">", value: after.createdAt },
        {
          and: [
            { column: "createdAt", op: "=", value: after.createdAt },
            { column: "id", op: ">", value: after.id },
          ],
        },
      ],
    });
  }
  return { and: conditions };
}

/**
 * The window's events the endpoint's subscription and filter match that have
 * no delivery to it, read a page at a time. Only an endpoint with a filter
 * has each payload read to apply it.
 */
async function undeliveredWindowEvents(
  db: MissedEventsReader,
  endpoint: WebhookEndpoint,
  window: MissedEventsWindow
): Promise<string[]> {
  const types = endpoint.eventTypes.includes(WEBHOOK_EVENT_WILDCARD)
    ? null
    : endpoint.eventTypes;
  if (types !== null && types.length === 0) return [];
  const found: string[] = [];
  let after: EventKey | null = null;
  for (;;) {
    const page: Array<EventRow & { createdAt: Date }> = await db.select<
      EventRow & { createdAt: Date }
    >("nextly_events", {
      columns: [
        "id",
        "createdAt",
        ...(endpoint.filter === null ? [] : ["payload"]),
      ],
      where: windowEventsWhere(endpoint, window, types, after),
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      limit: MISSED_EVENTS_PAGE,
    });
    const matching = page
      .filter(event => matchesEndpoint(endpoint, event))
      .map(event => String(event.id));
    const delivered = await eventsWithDeliveries(db, endpoint.id, matching);
    found.push(...matching.filter(id => !delivered.has(id)));
    const last = page[page.length - 1];
    if (page.length < MISSED_EVENTS_PAGE || last === undefined) return found;
    after = { createdAt: last.createdAt, id: String(last.id) };
  }
}

/**
 * Whether an event read for the window matches the endpoint: its types were
 * matched in the database, so only a filter is left to apply, through the
 * same targeting fan-out uses.
 */
function matchesEndpoint(endpoint: WebhookEndpoint, event: EventRow): boolean {
  if (endpoint.filter === null) return true;
  const envelope = parseEnvelope(event.payload);
  return (
    envelope !== null &&
    // Matched as if it were on: its being off is why the events were missed.
    selectDeliveryTargets([{ ...endpoint, enabled: true }], envelope).length > 0
  );
}

/** Of these events, the ones with a delivery row to this endpoint. */
async function eventsWithDeliveries(
  db: MissedEventsReader,
  webhookId: string,
  eventIds: readonly string[]
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let at = 0; at < eventIds.length; at += ID_CHUNK) {
    const rows = await db.select<{ eventId: string }>(
      "nextly_webhook_deliveries",
      {
        columns: ["eventId"],
        where: {
          and: [
            { column: "webhookId", op: "=", value: webhookId },
            {
              column: "eventId",
              op: "IN",
              value: eventIds.slice(at, at + ID_CHUNK),
            },
          ],
        },
      }
    );
    for (const row of rows) found.add(String(row.eventId));
  }
  return found;
}

/**
 * Send these missed events to the endpoint once, due now, in `tx`: a
 * delivery that was ended because the endpoint was off is sent again (the
 * unique (webhook, event) index allows no second row), and an event with no
 * delivery gets a new one. Returns how many were queued.
 */
export async function resendMissedEvents(
  tx: DeliveryRowsWriter & {
    insertMany(
      table: string,
      data: Record<string, unknown>[]
    ): Promise<unknown>;
  },
  webhookId: string,
  missed: readonly MissedEvent[],
  now: Date,
  newId: () => string = () => crypto.randomUUID()
): Promise<number> {
  const rearm = missed.flatMap(event =>
    event.deliveryId === null ? [] : [event.deliveryId]
  );
  for (let at = 0; at < rearm.length; at += ID_CHUNK) {
    // As a redelivery re-arms a delivery: due now, its attempts reset, its
    // history kept. Only a row still ended because the endpoint was off: one
    // a person has redelivered since, which a worker may hold, is left to it.
    await tx.update(
      "nextly_webhook_deliveries",
      {
        status: "pending",
        next_attempt_at: now,
        attempt_count: 0,
        locked_by: null,
        locked_until: null,
        updated_at: now,
      },
      {
        and: [
          { column: "webhookId", op: "=" as const, value: webhookId },
          {
            column: "id",
            op: "IN" as const,
            value: rearm.slice(at, at + ID_CHUNK),
          },
          { column: "status", op: "=" as const, value: "failed" },
          { column: "lastError", op: "=" as const, value: ENDPOINT_OFF_ERROR },
        ],
      }
    );
  }
  const rows = missed
    .filter(event => event.deliveryId === null)
    .map(event => deliveryRow(newId(), webhookId, event.eventId, now));
  for (let i = 0; i < rows.length; i += DELIVERY_INSERT_CHUNK) {
    await tx.insertMany(
      "nextly_webhook_deliveries",
      rows.slice(i, i + DELIVERY_INSERT_CHUNK)
    );
  }
  return missed.length;
}
