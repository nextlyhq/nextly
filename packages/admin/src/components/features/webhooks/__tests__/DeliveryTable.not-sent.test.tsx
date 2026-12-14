/**
 * A delivery the site's environment kept from being sent, as the delivery
 * log draws its row: "Not sent", neither failed nor waiting, with why
 * beneath it, and the status filter offering it by that name.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WebhookDeliverySummary } from "@admin/types/webhooks";

import { DeliveryTable } from "../DeliveryTable";

/** A delivery as the server lists it. */
function delivery(
  id: string,
  status: WebhookDeliverySummary["status"],
  lastError: string | null
): WebhookDeliverySummary {
  return {
    id,
    webhookId: "wh_1",
    eventId: `evt_${id}`,
    eventType: "entry.created",
    resource: { kind: "entry", collection: "posts", id: "p1", locale: null },
    status,
    attemptCount: 0,
    lastStatusCode: null,
    lastLatencyMs: null,
    lastError,
    nextAttemptAt: null,
    eventCreatedAt: "2026-12-13T10:00:00.000Z",
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:01.000Z",
  };
}

function renderRows(rows: WebhookDeliverySummary[]) {
  render(
    <DeliveryTable
      rows={rows}
      totalItems={rows.length}
      totalPages={1}
      page={0}
      pageSize={20}
      eventTypes={[]}
      onPageChange={vi.fn()}
      onPageSizeChange={vi.fn()}
      onStatusChange={vi.fn()}
      onEventTypeChange={vi.fn()}
      onRowClick={vi.fn()}
    />
  );
}

/**
 * The table row holding `text`. The list is drawn twice, as a table and as
 * cards for a narrow screen; the table's is read.
 */
function rowWith(text: string): HTMLElement {
  const row = within(screen.getByRole("table")).getByText(text).closest("tr");
  if (row === null) throw new Error(`no row holds "${text}"`);
  return row;
}

describe("a delivery the site's environment kept from being sent", () => {
  it("reads as Not sent on a local site, with why beneath it", () => {
    renderRows([
      delivery("d1", "not-sent", "Not sent: webhooks are off on local sites"),
    ]);

    const row = rowWith("Webhooks are off on local sites");
    expect(within(row).getByText("Not sent")).toBeInTheDocument();
    expect(within(row).queryByText("Failed")).not.toBeInTheDocument();
  });

  it("names the staging switch on a staging site", () => {
    renderRows([
      delivery(
        "d1",
        "not-sent",
        "Not sent: “Send from this staging site” is off for this webhook"
      ),
    ]);

    const row = rowWith(
      "“Send from this staging site” is off for this webhook"
    );
    expect(within(row).getByText("Not sent")).toBeInTheDocument();
  });

  it("says nothing beneath any other status, a failure's error included", () => {
    renderRows([delivery("d1", "failed", "http 500")]);

    const table = within(screen.getByRole("table"));
    expect(table.getByText("Failed")).toBeInTheDocument();
    // In any spelling: a reason line is made by capitalising the error.
    expect(screen.queryByText(/http 500/i)).not.toBeInTheDocument();
  });

  it("is offered by name in the status filter", () => {
    renderRows([]);

    fireEvent.click(screen.getByLabelText("Filter by status"));
    expect(
      screen.getByRole("option", { name: "Not sent" })
    ).toBeInTheDocument();
  });
});
