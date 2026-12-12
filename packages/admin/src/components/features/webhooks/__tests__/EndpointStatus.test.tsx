// @vitest-environment jsdom
/**
 * The Webhooks list's status for each of the four states, read from the
 * fields the server sends. What separates a correct list from a plausible
 * broken one is the difference between the two kinds of disabled: one the
 * site disabled reads "Disabled after failing" with a danger mark, when and
 * what it missed, and one a person disabled stays today's grey "Disabled",
 * even when it still holds an unanswered resend window. Each case is drawn
 * through the real table, so the cell the list shows is what is asserted.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { formatDateTime } from "@admin/lib/dates/format";
import type { WebhookEndpointSummary } from "@admin/types/webhooks";

import { WebhookTable } from "../WebhookTable";

const BASE: WebhookEndpointSummary = {
  id: "wh_1",
  name: "Stock sync",
  urlPrefix: "https://pos.example.com/hooks",
  enabled: true,
  eventTypes: ["entry.created"],
  headers: null,
  secretPrefix: "whsec_",
  secrets: [],
  createdBy: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  failing: null,
  switchedOff: null,
};

const SWITCHED_OFF_AT = "2026-11-26T21:47:00.000Z";
const SWITCH_OFF_AT = "2026-11-28T18:30:00.000Z";

/** The status cell of the one row the table draws. */
function statusCell(webhook: WebhookEndpointSummary): HTMLElement {
  render(
    <WebhookTable
      data={[webhook]}
      canUpdate={true}
      canDelete={true}
      canViewDeliveries={true}
      onEdit={vi.fn()}
      onToggleEnabled={vi.fn()}
      onTest={vi.fn()}
      onDelete={vi.fn()}
      onViewDeliveries={vi.fn()}
    />
  );
  const table = screen.getByRole("table");
  const [row] = within(table).getAllByRole("row").slice(1);
  // The Status column is the third: Name, Payload URL, Status.
  return within(row).getAllByRole("cell")[2];
}

/** The badge's own variant, as the shared Badge names it. */
function badgeSlot(cell: HTMLElement): string | null {
  return (
    cell.querySelector("[data-slot^='badge.']")?.getAttribute("data-slot") ??
    null
  );
}

describe("the Webhooks list's status", () => {
  it("shows an endpoint the site disabled as Disabled after failing, red, with when and what it missed", () => {
    const cell = statusCell({
      ...BASE,
      enabled: false,
      switchedOff: {
        at: SWITCHED_OFF_AT,
        reason: "503 Service Unavailable",
        missedEvents: 14,
        until: null,
        failures: 9,
        failingSince: "2026-11-25T21:10:00.000Z",
      },
    });
    expect(within(cell).getByText("Disabled after failing")).toBeTruthy();
    expect(badgeSlot(cell)).toBe("badge.destructive");
    expect(cell.textContent).toContain(
      `${formatDateTime(SWITCHED_OFF_AT)} · 14 missed events`
    );
  });

  it("shows an endpoint a person disabled as today's grey Disabled, with no line", () => {
    const cell = statusCell({ ...BASE, enabled: false });
    expect(within(cell).getByText("Disabled")).toBeTruthy();
    expect(badgeSlot(cell)).toBe("badge.default");
    expect(cell.textContent).toBe("Disabled");
  });

  it("reads a person's Disabled, not the site's, after the endpoint was enabled and disabled again", () => {
    // Enabled since the switch-off (`until` set), then a person turned it off
    // before answering the offer: the record stays, but it is theirs now.
    const cell = statusCell({
      ...BASE,
      enabled: false,
      switchedOff: {
        at: SWITCHED_OFF_AT,
        reason: "503 Service Unavailable",
        missedEvents: 14,
        until: "2026-11-28T11:40:00.000Z",
        failures: null,
        failingSince: null,
      },
    });
    expect(badgeSlot(cell)).toBe("badge.default");
    expect(cell.textContent).toBe("Disabled");
  });

  it("shows a failing endpoint as Failing, amber, with the date it will be disabled", () => {
    const cell = statusCell({
      ...BASE,
      failing: {
        since: "2026-11-27T18:30:00.000Z",
        switchOffAt: SWITCH_OFF_AT,
        count: 7,
      },
    });
    expect(within(cell).getByText("Failing")).toBeTruthy();
    expect(badgeSlot(cell)).toBe("badge.warning");
    expect(
      within(cell).getByText(
        `Will be disabled on ${formatDateTime(SWITCH_OFF_AT)}`
      )
    ).toBeTruthy();
  });

  it("shows an endpoint enabled again, with its resend offer open, as Enabled", () => {
    const cell = statusCell({
      ...BASE,
      switchedOff: {
        at: SWITCHED_OFF_AT,
        reason: "503 Service Unavailable",
        missedEvents: 14,
        until: "2026-11-28T11:40:00.000Z",
        failures: null,
        failingSince: null,
      },
    });
    expect(badgeSlot(cell)).toBe("badge.success");
    expect(cell.textContent).toBe("Enabled");
  });
});
