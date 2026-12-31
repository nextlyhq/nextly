import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { WebhookDeliveryDetail } from "@admin/types/webhooks";

import { DeliveryDetailContent } from "../[deliveryId]";

// The spies are created with `vi.hoisted` because `vi.mock` factories are
// hoisted above the imports and would otherwise reference these before they
// exist; hoisting the spy definitions to the same level lets the factories
// close over them.
const { useDelivery, useRedeliver, redeliverMutate, canFor } = vi.hoisted(
  () => ({
    useDelivery: vi.fn(),
    useRedeliver: vi.fn(),
    redeliverMutate: vi.fn(),
    canFor: vi.fn((_slug: string) => true),
  })
);

vi.mock("@admin/hooks/queries", () => ({
  useDelivery: (webhookId: string, deliveryId: string) =>
    useDelivery(webhookId, deliveryId),
  useRedeliver: () => useRedeliver(),
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => canFor(slug),
}));

const DELIVERY: WebhookDeliveryDetail = {
  id: "dlv_1",
  webhookId: "wh_1",
  eventId: "evt_1",
  eventType: "entry.created",
  resource: { kind: "entry", collection: "posts", id: "p1", locale: null },
  status: "failed",
  attemptCount: 2,
  lastStatusCode: 500,
  lastLatencyMs: 120,
  lastError: "Internal Server Error",
  nextAttemptAt: "2026-07-24T10:00:00.000Z",
  eventCreatedAt: "2026-07-24T09:00:00.000Z",
  createdAt: "2026-07-24T09:00:01.000Z",
  updatedAt: "2026-07-24T09:05:00.000Z",
  lastResponseSnippet: "upstream error body",
  attempts: [
    { at: "2026-07-24T09:00:02.000Z", outcome: "retrying", statusCode: 503 },
    {
      at: "2026-07-24T09:05:00.000Z",
      outcome: "failed",
      statusCode: 500,
      error: "boom",
    },
  ],
};

describe("DeliveryDetailContent", () => {
  beforeEach(() => {
    useDelivery.mockReset();
    useRedeliver.mockReset();
    redeliverMutate.mockReset();
    canFor.mockReset();
    canFor.mockImplementation(() => true);
    useRedeliver.mockReturnValue({ mutate: redeliverMutate, isPending: false });
  });

  it("renders the status, response snippet, and the attempt timeline newest-first", () => {
    useDelivery.mockReturnValue({
      data: DELIVERY,
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getAllByText("entry.created").length).toBeGreaterThan(0);
    expect(screen.getByText("upstream error body")).toBeInTheDocument();

    // The two attempt outcomes both render; the failed one (last chronologically)
    // appears before the retrying one because the timeline is reversed.
    const failed = screen.getByText("failed");
    const retrying = screen.getByText("retrying");
    expect(
      failed.compareDocumentPosition(retrying) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("says why a delivery the site's environment kept from being sent was not sent, as no error", () => {
    useDelivery.mockReturnValue({
      data: {
        ...DELIVERY,
        status: "not-sent",
        attemptCount: 0,
        lastStatusCode: null,
        lastLatencyMs: null,
        lastError: "Not sent: webhooks are off on local sites",
        nextAttemptAt: null,
        lastResponseSnippet: null,
        attempts: [],
      },
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    expect(screen.getByText("Not sent")).toBeInTheDocument();
    expect(screen.getByText("Reason")).toBeInTheDocument();
    expect(
      screen.getByText("Webhooks are off on local sites")
    ).toBeInTheDocument();
    expect(screen.queryByText("Last error")).not.toBeInTheDocument();
    // Nothing reads as waiting for an attempt that will not come.
    expect(screen.getByText("None: it was not sent")).toBeInTheDocument();
    expect(screen.getByText("None: it was not sent.")).toBeInTheDocument();
    expect(screen.queryByText(/yet/)).not.toBeInTheDocument();
  });

  it("scopes the attempt counter to the current cycle without hiding prior history", () => {
    // A redelivery resets attemptCount to 0 for the new cycle but keeps the
    // attempt history. The counter is labelled "this cycle" so 0 is not a
    // contradiction, and the prior attempts still render in the timeline.
    useDelivery.mockReturnValue({
      data: { ...DELIVERY, attemptCount: 0 },
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    expect(screen.getByText("Attempts (this cycle)")).toBeInTheDocument();
    expect(screen.getByText("retrying")).toBeInTheDocument();
    expect(screen.getByText("failed")).toBeInTheDocument();
  });

  it("notes truncation when the attempt log is at its cap", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      at: `2026-07-24T09:${String(i).padStart(2, "0")}:00.000Z`,
      outcome: "retrying",
    }));
    useDelivery.mockReturnValue({
      data: { ...DELIVERY, attemptCount: 25, attempts: many },
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    // The scalar reflects the true cycle counter (25), and the timeline is
    // honest that only the most recent 20 records are shown.
    expect(screen.getByText("25")).toBeInTheDocument();
    expect(screen.getByText(/most recent 20 attempts/i)).toBeInTheDocument();
  });

  it("fires a redelivery when the button is clicked", async () => {
    useDelivery.mockReturnValue({
      data: DELIVERY,
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    await userEvent.click(screen.getByRole("button", { name: /redeliver/i }));
    expect(redeliverMutate).toHaveBeenCalledWith(
      { webhookId: "wh_1", deliveryId: "dlv_1" },
      expect.anything()
    );
  });

  it("disables Redeliver while a redelivery is in flight", () => {
    useDelivery.mockReturnValue({
      data: DELIVERY,
      isLoading: false,
      isError: false,
    });
    useRedeliver.mockReturnValue({ mutate: redeliverMutate, isPending: true });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    expect(screen.getByRole("button", { name: /redeliver/i })).toBeDisabled();
  });

  it("hides Redeliver for a user without update-webhooks", () => {
    canFor.mockImplementation(() => false);
    useDelivery.mockReturnValue({
      data: DELIVERY,
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    expect(
      screen.queryByRole("button", { name: /redeliver/i })
    ).not.toBeInTheDocument();
  });

  it("notes that request payload and headers are not stored", () => {
    useDelivery.mockReturnValue({
      data: DELIVERY,
      isLoading: false,
      isError: false,
    });
    render(<DeliveryDetailContent webhookId="wh_1" deliveryId="dlv_1" />);

    expect(
      screen.getByText(/request body and headers are not stored/i)
    ).toBeInTheDocument();
  });
});
