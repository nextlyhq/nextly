"use client";

/**
 * Presentational helpers for webhook status. Uses the existing token-backed
 * Badge variants (already covered by the UI contrast test), so no new colour
 * pairing is introduced.
 *
 * An endpoint's status is one of four, worked out once by `endpointHealth`
 * from what the server reads back, and every screen draws from that answer:
 * "Enabled", "Failing" (every delivery has failed for half a day; the site
 * will disable it), "Disabled" (a person did) and "Disabled after failing"
 * (the site did). "Disabled" and "Enable" are the words for both kinds of
 * disabled; the site's own carries "after failing" and a danger mark.
 */

import { Badge } from "@nextlyhq/ui";
import type React from "react";

import { formatDateTime } from "@admin/lib/dates/format";
import {
  WEBHOOK_EVENT_WILDCARD,
  type WebhookEndpointSummary,
  type WebhookEventSubscription,
} from "@admin/types/webhooks";

/** What `endpointHealth` reads from an endpoint. */
type EndpointHealthInput = Pick<
  WebhookEndpointSummary,
  "enabled" | "failing" | "switchedOff"
>;

/** An endpoint's status, as every webhook screen shows it. */
export type EndpointHealth =
  | { kind: "enabled" }
  | { kind: "disabled" }
  | { kind: "failing"; since: string; switchOffAt: string; count: number }
  | {
      kind: "disabled-after-failing";
      at: string;
      reason: string;
      missedEvents: number;
      /** The run that ended in it, when the read still carries it. */
      run: { count: number; since: string } | null;
    };

/**
 * The one answer to "what state is this endpoint in". The site's own
 * disabling is the record with no `until` (it is still off); a record WITH
 * `until` was enabled again since, so a later "off" was a person's.
 */
export function endpointHealth(webhook: EndpointHealthInput): EndpointHealth {
  const off = webhook.switchedOff;
  if (!webhook.enabled) {
    if (off !== null && off.until === null) {
      return {
        kind: "disabled-after-failing",
        at: off.at,
        reason: off.reason,
        missedEvents: off.missedEvents,
        run:
          off.failures !== null && off.failingSince !== null
            ? { count: off.failures, since: off.failingSince }
            : null,
      };
    }
    return { kind: "disabled" };
  }
  if (webhook.failing !== null) {
    return {
      kind: "failing",
      since: webhook.failing.since,
      switchOffAt: webhook.failing.switchOffAt,
      count: webhook.failing.count,
    };
  }
  return { kind: "enabled" };
}

/** The resend offer an endpoint holds, once it is enabled again. */
export interface ResendOffer {
  missedEvents: number;
  /** When the site disabled it: the start of the window. */
  from: string;
  /** When a person enabled it again: the end of the window. */
  until: string;
}

/**
 * The offer to resend what an endpoint missed: open from the moment a person
 * enables it again until they resend or decline. A person who disables it
 * again before answering keeps it, but it can't be answered while off, so it
 * is offered only while the endpoint is on.
 */
export function resendOffer(webhook: EndpointHealthInput): ResendOffer | null {
  const off = webhook.switchedOff;
  if (!webhook.enabled || off === null || off.until === null) return null;
  return { missedEvents: off.missedEvents, from: off.at, until: off.until };
}

/** "1 missed event", "14 missed events". */
export function missedEventsLabel(count: number): string {
  return `${count} missed ${count === 1 ? "event" : "events"}`;
}

/** The badge's words and its variant, for each status. */
const HEALTH_BADGE: Record<
  EndpointHealth["kind"],
  {
    label: string;
    variant: "success" | "warning" | "destructive" | "default";
  }
> = {
  enabled: { label: "Enabled", variant: "success" },
  failing: { label: "Failing", variant: "warning" },
  disabled: { label: "Disabled", variant: "default" },
  "disabled-after-failing": {
    label: "Disabled after failing",
    variant: "destructive",
  },
};

/** The status pill for an endpoint: the word carries it, the dot marks it. */
const EndpointStatusBadge: React.FC<{ health: EndpointHealth }> = ({
  health,
}) => {
  const { label, variant } = HEALTH_BADGE[health.kind];
  return <Badge variant={variant}>{label}</Badge>;
};

/**
 * The line under the badge in the Webhooks list: when a failing endpoint
 * will be disabled, or when the site disabled one and how many events it has
 * missed. Nothing for an endpoint that is simply on or off.
 */
const EndpointStatusLine: React.FC<{ health: EndpointHealth }> = ({
  health,
}) => {
  if (health.kind === "failing") {
    return (
      <span className="mt-1 block text-xs text-warning-text">
        Will be disabled on {formatDateTime(health.switchOffAt)}
      </span>
    );
  }
  if (health.kind === "disabled-after-failing") {
    return (
      <span className="mt-1 block text-xs text-muted-foreground">
        {formatDateTime(health.at)} · {missedEventsLabel(health.missedEvents)}
      </span>
    );
  }
  return null;
};

/** The list's status cell: the badge, with its line below when it has one. */
export const EndpointStatusCell: React.FC<{
  webhook: EndpointHealthInput;
}> = ({ webhook }) => {
  const health = endpointHealth(webhook);
  return (
    <div className="min-w-0">
      <EndpointStatusBadge health={health} />
      <EndpointStatusLine health={health} />
    </div>
  );
};

/** A compact label for an endpoint's event subscription. */
export function describeEvents(eventTypes: WebhookEventSubscription[]): string {
  if (eventTypes.includes(WEBHOOK_EVENT_WILDCARD)) return "All events";
  if (eventTypes.length === 1) return "1 event";
  return `${eventTypes.length} events`;
}
