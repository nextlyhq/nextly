/**
 * Webhook + event system tables — SQLite.
 *
 * See `./postgres.ts` for the full documentation of the three tables. SQLite
 * differences: `text` for all string and JSON columns (JSON is stored as text),
 * `integer { mode: "timestamp" }` for datetimes, and `integer { mode: "boolean" }`
 * for booleans.
 *
 * @module schemas/webhooks/sqlite
 */

import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { users } from "../users/sqlite";

export const nextlyEvents = sqliteTable(
  "nextly_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    resourceKind: text("resource_kind").notNull(),
    resourceCollection: text("resource_collection"),
    resourceId: text("resource_id"),
    // JSON stored as TEXT on SQLite; `mode: "json"` gives Drizzle the same
    // object-in/object-out interface as the PG jsonb / MySQL json columns, so
    // delivery code never special-cases SQLite. Same TEXT DDL either way.
    payload: text("payload", { mode: "json" }).notNull(),
    actorType: text("actor_type"),
    actorId: text("actor_id"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    // Set by the drain's fan-out pass once delivery rows exist for this event;
    // NULL means the event still needs fan-out.
    fannedOutAt: integer("fanned_out_at", { mode: "timestamp" }),
    // Which retention window governs this row; see the PostgreSQL definition.
    // Whether the action this row describes succeeded. Defaults to "success"
    // because a row is only written inside the transaction of a change that
    // commits, so every event recorded before this column existed was one —
    // which is also why the default is the correct value for those rows.
    outcome: text("outcome").notNull().default("success"),
    retentionClass: text("retention_class").notNull().default("webhook"),
  },
  t => [
    index("nextly_events_type_created_at_idx").on(t.type, t.createdAt),
    // The fan-out pass scans for events still needing fan-out, oldest first.
    index("nextly_events_fanned_out_at_idx").on(t.fannedOutAt, t.createdAt),
    // Retention prunes one class at a time, oldest first.
    index("nextly_events_retention_idx").on(t.retentionClass, t.createdAt),
  ]
);

// Kept parallel per dialect: each dialect's Drizzle column builders differ.
// fallow-ignore-next-line code-duplication
export const nextlyWebhooks = sqliteTable(
  "nextly_webhooks",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    // The target address, sealed with the site's main secret: it often carries
    // the receiver's own key (Slack, Discord and Zapier links do).
    url: text("url").notNull(),
    // Its scheme, host and at most its path's first word, for screens, alerts and logs;
    // never the rest of the path, the query or the fragment. Empty only on a
    // row written before addresses were sealed, until `nextly migrate` fills it.
    urlPrefix: text("url_prefix"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    // "Send from this staging site": whether a person switched this endpoint
    // on for this staging site, whose webhooks are off one by one until they
    // are. Off by default, so every row an installation already holds reads
    // as off; a production site never sets it, so a copy of its database
    // sends nothing from a staging site.
    sendFromStaging: integer("send_from_staging", { mode: "boolean" })
      .notNull()
      .default(false),
    // JSON columns use `mode: "json"` for parity with the PG/MySQL
    // jsonb/json columns (same TEXT DDL on SQLite).
    eventTypes: text("event_types", { mode: "json" }).notNull(),
    filter: text("filter", { mode: "json" }),
    headers: text("headers", { mode: "json" }),
    secretHash: text("secret_hash", { mode: "json" }).notNull(),
    secretPrefix: text("secret_prefix").notNull(),
    fieldAllowlist: text("field_allowlist", { mode: "json" }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    // Soft-delete marker; see the PostgreSQL definition. Deleting an endpoint
    // stamps this instead of removing the row, so its delivery history and
    // attribution survive. NULL means live.
    deletedAt: integer("deleted_at", { mode: "timestamp" }),
    // The failure run and the switch-off record; see the PostgreSQL
    // definition.
    failureCount: integer("failure_count"),
    failingSince: integer("failing_since", { mode: "timestamp" }),
    switchedOffAt: integer("switched_off_at", { mode: "timestamp" }),
    switchedOffReason: text("switched_off_reason"),
    switchedOffUntil: integer("switched_off_until", { mode: "timestamp" }),
  },
  t => [index("nextly_webhooks_enabled_idx").on(t.enabled)]
);

export const nextlyWebhookDeliveries = sqliteTable(
  "nextly_webhook_deliveries",
  {
    id: text("id").primaryKey(),
    // Both cascades are deliberate; see the PostgreSQL definition. Endpoints are
    // soft-deleted so the webhook cascade never fires for retirement (history is
    // kept); the event cascade is how retention prunes an event with its attempts.
    webhookId: text("webhook_id")
      .notNull()
      .references(() => nextlyWebhooks.id, { onDelete: "cascade" }),
    eventId: text("event_id")
      .notNull()
      .references(() => nextlyEvents.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp" }),
    lockedBy: text("locked_by"),
    lockedUntil: integer("locked_until", { mode: "timestamp" }),
    lastStatusCode: integer("last_status_code"),
    lastLatencyMs: integer("last_latency_ms"),
    lastError: text("last_error"),
    lastResponseSnippet: text("last_response_snippet"),
    // JSON array of per-attempt records; `mode: "json"` matches PG/MySQL.
    attempts: text("attempts", { mode: "json" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  t => [
    index("nextly_webhook_deliveries_status_next_idx").on(
      t.status,
      t.nextAttemptAt
    ),
    // One delivery per (webhook, event): fan-out and retry both insert with
    // ON CONFLICT DO NOTHING, so a duplicate capture can never double-send.
    // The leading webhook_id column also serves lookups scoped to an endpoint.
    uniqueIndex("nextly_webhook_deliveries_webhook_event_unique").on(
      t.webhookId,
      t.eventId
    ),
    // Index event_id for the event -> deliveries cascade delete and
    // event-scoped admin queries.
    index("nextly_webhook_deliveries_event_idx").on(t.eventId),
    // Retention scans terminal rows oldest-first; see the PostgreSQL definition.
    index("nextly_webhook_deliveries_retention_idx").on(t.status, t.updatedAt),
    // The admin delivery log lists one endpoint's deliveries newest-first,
    // paged. This composite matches the (webhook_id, created_at DESC, id DESC)
    // access pattern so a page reads an index range instead of sorting every
    // row for the endpoint as its history grows.
    index("nextly_webhook_deliveries_webhook_created_idx").on(
      t.webhookId,
      t.createdAt,
      t.id
    ),
  ]
);
