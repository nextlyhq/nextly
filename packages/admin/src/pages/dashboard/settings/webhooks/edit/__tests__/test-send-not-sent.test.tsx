// @vitest-environment jsdom
/**
 * "Send test" on a webhook's page when the site's environment keeps the
 * test back, drawn as the page is over a small fake of the webhook REST
 * calls: the result says it was not sent and why, as a not-sent delivery's
 * row does, as information rather than a failure; on a staging site whose
 * switch is off it also says how to send one. A test that went out still
 * reads as delivered.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import type {
  WebhookEndpointSummary,
  WebhookTestResult,
} from "@admin/types/webhooks";

import EditWebhookPage from "../[id]";

const { api, server, toast } = vi.hoisted(() => ({
  server: { endpoint: null as WebhookEndpointSummary | null },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  api: {
    getWebhook: vi.fn(),
    updateWebhook: vi.fn(),
    listWebhookEventTypes: vi.fn(),
    testEndpoint: vi.fn(),
    resendMissedEvents: vi.fn(),
    declineMissedEvents: vi.fn(),
  },
}));

vi.mock("@admin/services/webhookApi", () => ({ webhookApi: api }));

vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast,
}));

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    can: () => true,
    hasPermission: () => true,
    hasAnswer: true,
    isLoading: false,
    error: null,
  }),
}));

vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({
    route: { params: { id: "wh_1" } },
    outside: false,
    pathname: "/admin/settings/webhooks/edit/wh_1",
  }),
}));

/** A failing endpoint, whose notice offers Send test, on a site with `sendFromStaging`. */
function failing(sendFromStaging: boolean | null): WebhookEndpointSummary {
  return {
    id: "wh_1",
    name: "Orders",
    urlPrefix: "https://hooks.example.com/",
    enabled: true,
    eventTypes: ["entry.created"],
    headers: null,
    secretPrefix: "whsec_",
    secrets: [],
    createdBy: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    failing: {
      since: "2026-12-12T00:00:00.000Z",
      switchOffAt: "2026-12-13T00:00:00.000Z",
      count: 5,
    },
    switchedOff: null,
    sendFromStaging,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getWebhook.mockImplementation(async () =>
    structuredClone(server.endpoint)
  );
  api.listWebhookEventTypes.mockResolvedValue([
    { type: "entry.created", label: "Entry created", owner: "core" },
  ]);
});

/** Send test from the endpoint's notice, answered with `result`. */
async function sendTest(result: WebhookTestResult): Promise<void> {
  api.testEndpoint.mockResolvedValue(result);
  const user = userEvent.setup();
  render(<EditWebhookPage />);
  const notice = await screen.findByRole("status", { name: /^Failing/ });
  await user.click(within(notice).getByRole("button", { name: "Send test" }));
  await vi.waitFor(() =>
    expect(
      toast.info.mock.calls.length +
        toast.success.mock.calls.length +
        toast.error.mock.calls.length
    ).toBe(1)
  );
}

describe("a test the site's environment keeps back", () => {
  it("says on a local site that it was not sent, and why, as no failure", async () => {
    server.endpoint = failing(null);
    await sendTest({
      delivered: false,
      latencyMs: 0,
      notSent: "Not sent: webhooks are off on local sites",
    });

    expect(toast.info).toHaveBeenCalledWith("Test event not sent", {
      description: "Webhooks are off on local sites.",
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says on a staging site how to send one, while its switch is off", async () => {
    server.endpoint = failing(false);
    await sendTest({
      delivered: false,
      latencyMs: 0,
      notSent:
        "Not sent: “Send from this staging site” is off for this webhook",
    });

    expect(toast.info).toHaveBeenCalledWith("Test event not sent", {
      description:
        "“Send from this staging site” is off for this webhook. To send one, turn on “Send from this staging site” on this webhook’s page and save.",
    });
  });

  it("leaves a test that went out reading as delivered", async () => {
    server.endpoint = failing(true);
    await sendTest({ delivered: true, statusCode: 200, latencyMs: 42 });

    expect(toast.success).toHaveBeenCalledWith("Test event delivered", {
      description: "Responded 200 in 42ms.",
    });
    expect(toast.info).not.toHaveBeenCalled();
  });
});
