/**
 * Client-side validation and wire-mapping for the webhook endpoint form.
 *
 * The zod rules mirror the server (`packages/nextly/src/schemas/_zod/webhooks.ts`)
 * so a mistake surfaces on the field instead of as a round-trip 400. The mapping
 * helpers encode the redaction contract: reading an endpoint returns header
 * values as a placeholder, and updating REPLACES the whole header set, so the
 * only safe edits are "leave headers untouched" (omit them) or "re-enter the
 * full set" (send them all) — never echo the placeholder back.
 */

import { z } from "@admin/lib/forms/form-zod";
import {
  REDACTED_HEADER_VALUE,
  WEBHOOK_EVENT_WILDCARD,
  type CreateWebhookInput,
  type UpdateWebhookInput,
  type WebhookEndpointSummary,
  type WebhookEventSubscription,
  type WebhookEventType,
} from "@admin/types/webhooks";

// RFC 9110 token for a header name; printable-ASCII (+ HTAB) for a value —
// identical to the server so the two never disagree.
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
const RESERVED_HEADER_PREFIXES = ["webhook-", "content-type", "user-agent"];

export interface HeaderRow {
  name: string;
  value: string;
}

export interface WebhookFormValues {
  name: string;
  /**
   * A new address. On edit it starts empty and empty keeps the saved one: the
   * server stores addresses sealed and never sends one back, since it often
   * carries the receiver's key.
   */
  url: string;
  /** On edit: an address is saved, so an empty `url` keeps it. */
  hasSavedUrl: boolean;
  /** Subscribe to every event (the `*` wildcard); disables specific types. */
  allEvents: boolean;
  eventTypes: WebhookEventType[];
  headers: HeaderRow[];
  /** On edit: remove all currently-configured headers (sends `headers: null`). */
  clearExistingHeaders: boolean;
  enabled: boolean;
  /**
   * On edit, on a site that has it: "Send from this staging site". `null`
   * where the form has no such switch (a new endpoint, or a site that is not
   * staging), which never reaches the server.
   */
  sendFromStaging: boolean | null;
}

const headerRowSchema = z.object({
  name: z.string().check(
    z.minLength(1, "Header name is required."),
    z.maxLength(256, "Header name must be 256 characters or fewer."),
    z.regex(
      HEADER_NAME,
      "Header names may only contain letters, digits and !#$%&'*+-.^_`|~"
    ),
    z.refine(
      name =>
        !RESERVED_HEADER_PREFIXES.some(reserved =>
          name.toLowerCase().startsWith(reserved)
        ),
      "webhook-*, content-type and user-agent are set by delivery and cannot be overridden."
    )
  ),
  // The value may be empty (the server accepts it); only the redacted
  // placeholder and control characters are rejected.
  value: z.string().check(
    z.maxLength(4096, "Header value must be 4096 characters or fewer."),
    z.regex(
      HEADER_VALUE,
      "Header values cannot contain line breaks or control characters."
    ),
    z.refine(
      value => value !== REDACTED_HEADER_VALUE,
      "Re-enter the real value; the hidden placeholder cannot be saved."
    )
  ),
});

/** The value as a URL, or null when it does not parse. */
function asUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export const webhookFormSchema: z.ZodMiniObject<{
  name: z.ZodMiniString<string>;
  url: z.ZodMiniString<string>;
  allEvents: z.ZodMiniBoolean<boolean>;
  eventTypes: z.ZodMiniArray<z.ZodMiniString<string>>;
  headers: z.ZodMiniArray<
    z.ZodMiniObject<
      {
        name: z.ZodMiniString<string>;
        value: z.ZodMiniString<string>;
      },
      z.core.$strip
    >
  >;
  clearExistingHeaders: z.ZodMiniBoolean<boolean>;
  enabled: z.ZodMiniBoolean<boolean>;
  hasSavedUrl: z.ZodMiniBoolean<boolean>;
  sendFromStaging: z.ZodMiniNullable<z.ZodMiniBoolean<boolean>>;
}> = z
  .object({
    name: z
      .string()
      .check(
        z.trim(),
        z.minLength(1, "Name is required."),
        z.maxLength(255, "Name must be 255 characters or fewer.")
      ),
    // Empty is judged with the whole form below: it keeps a saved address,
    // and is missing one when there is none.
    url: z.string().check(
      z.trim(),
      z.maxLength(2048, "URL must be 2048 characters or fewer."),
      z.refine(
        value => value === "" || asUrl(value) !== null,
        "Must be a valid URL."
      ),
      // The delivery transport speaks HTTPS only, so reject other schemes here
      // rather than after a round trip.
      z.refine(
        value => (asUrl(value)?.protocol ?? "https:") === "https:",
        "Use an HTTPS URL."
      )
    ),
    allEvents: z.boolean(),
    // Which types exist is the server's to say, and it judges them again on
    // save; the form offers only the ones it lists.
    eventTypes: z.array(z.string()),
    headers: z.array(headerRowSchema),
    clearExistingHeaders: z.boolean(),
    enabled: z.boolean(),
    hasSavedUrl: z.boolean(),
    sendFromStaging: z.nullable(z.boolean()),
  })
  .check(
    z.refine(values => values.hasSavedUrl || values.url.trim() !== "", {
      message: "URL is required.",
      path: ["url"],
    }),
    z.refine(values => values.allEvents || values.eventTypes.length >= 1, {
      message: "Subscribe to at least one event type.",
      path: ["eventTypes"],
    }),
    z.refine(
      values => {
        const names = values.headers.map(header => header.name.toLowerCase());
        return new Set(names).size === names.length;
      },
      { message: "Header names must be unique.", path: ["headers"] }
    )
  );

/** Rows with a real name become a `{ name: value }` record; empty set → undefined. */
function headersRecord(rows: HeaderRow[]): Record<string, string> | undefined {
  const named = rows.filter(row => row.name.trim() !== "");
  if (named.length === 0) return undefined;
  const record: Record<string, string> = {};
  for (const row of named) record[row.name.trim()] = row.value;
  return record;
}

function sameEvents(
  a: WebhookEventSubscription[],
  b: WebhookEventSubscription[]
): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every(value => set.has(value));
}

function resolvedEventTypes(
  values: WebhookFormValues
): WebhookEventSubscription[] {
  return values.allEvents ? [WEBHOOK_EVENT_WILDCARD] : values.eventTypes;
}

export function toCreateInput(values: WebhookFormValues): CreateWebhookInput {
  return {
    name: values.name.trim(),
    url: values.url.trim(),
    eventTypes: resolvedEventTypes(values),
    enabled: values.enabled,
    headers: headersRecord(values.headers),
  };
}

/**
 * Build the minimal PATCH: only changed fields. Headers follow the redaction +
 * full-replace contract: entered rows REPLACE the whole set, the explicit
 * "remove all" flag CLEARS it (`null`), and otherwise (no rows, not cleared)
 * they are left unchanged (omitted). Reads never seed rows, so an untouched
 * edit naturally keeps the existing headers.
 */
export function toUpdateInput(
  values: WebhookFormValues,
  context: { original: WebhookEndpointSummary }
): UpdateWebhookInput {
  const { original } = context;
  const patch: UpdateWebhookInput = {};

  const name = values.name.trim();
  if (name !== original.name) patch.name = name;

  // A typed address replaces the saved one whole; an empty field keeps it.
  const url = values.url.trim();
  if (url !== "") patch.url = url;

  const eventTypes = resolvedEventTypes(values);
  if (!sameEvents(eventTypes, original.eventTypes))
    patch.eventTypes = eventTypes;

  if (values.enabled !== original.enabled) patch.enabled = values.enabled;

  // Sent only where the form has the switch and it moved: a save that
  // leaves it alone asks nothing more of the person saving.
  if (
    values.sendFromStaging !== null &&
    values.sendFromStaging !== (original.sendFromStaging ?? null)
  ) {
    patch.sendFromStaging = values.sendFromStaging;
  }

  // Clear takes precedence: the "remove all" flag hides the row editor, so any
  // rows left behind are stale and must not resurrect the headers it clears.
  if (values.clearExistingHeaders) {
    patch.headers = null;
  } else {
    const headers = headersRecord(values.headers);
    if (headers !== undefined) patch.headers = headers;
  }

  return patch;
}

/**
 * Seed form values from a loaded endpoint. The editable headers list starts
 * EMPTY: a read redacts header values and an update replaces the whole set, so
 * seeding rows would either force re-entry of every value or overwrite real
 * values with blanks. The edit page shows the current header names read-only
 * instead, and an untouched headers section is omitted from the PATCH.
 */
export function toFormValues(
  endpoint: WebhookEndpointSummary
): WebhookFormValues {
  const allEvents = endpoint.eventTypes.includes(WEBHOOK_EVENT_WILDCARD);
  return {
    name: endpoint.name,
    // Never seeded: the saved address is not sent back (`urlPrefix` names it).
    url: "",
    hasSavedUrl: true,
    allEvents,
    eventTypes: allEvents
      ? []
      : endpoint.eventTypes.filter(type => type !== WEBHOOK_EVENT_WILDCARD),
    headers: [],
    clearExistingHeaders: false,
    enabled: endpoint.enabled,
    sendFromStaging: endpoint.sendFromStaging ?? null,
  };
}
