// @vitest-environment jsdom
/**
 * "Send from this staging site" on a webhook's page, drawn as the page is,
 * over a small fake of the webhook REST calls:
 *
 * - shown only where the endpoint as read carries the switch, which only a
 *   staging site's read does; a local or production site's page has none;
 * - saved with the form, and sent only when it moved;
 * - shown off to the touch, saying who can switch it, to a person who may
 *   change the webhook and not the site's settings, as the server refuses
 *   them.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { WebhookEndpointSummary } from "@admin/types/webhooks";

import EditWebhookPage from "../[id]";

const { api, server, permissions, navigateTo } = vi.hoisted(() => ({
  server: { endpoint: null as WebhookEndpointSummary | null },
  permissions: { settings: true },
  navigateTo: vi.fn(),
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

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    // Every webhook permission; the settings one as the case says.
    can: (slug: string) =>
      slug === "update-settings" ? permissions.settings : true,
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

vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo,
}));

/** An enabled endpoint, as a site with `sendFromStaging` reads it. */
function endpoint(
  sendFromStaging: boolean | null | undefined
): WebhookEndpointSummary {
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
    failing: null,
    switchedOff: null,
    ...(sendFromStaging === undefined ? {} : { sendFromStaging }),
  };
}

const SWITCH = "Send from this staging site";

beforeEach(() => {
  vi.clearAllMocks();
  permissions.settings = true;
  api.getWebhook.mockImplementation(async () =>
    structuredClone(server.endpoint)
  );
  api.listWebhookEventTypes.mockResolvedValue([
    { type: "entry.created", label: "Entry created", owner: "core" },
  ]);
  api.updateWebhook.mockImplementation(
    async (_id: string, input: Partial<WebhookEndpointSummary>) => {
      server.endpoint = {
        ...(server.endpoint as WebhookEndpointSummary),
        ...input,
      };
      return structuredClone(server.endpoint);
    }
  );
});

/** The page, once the endpoint has arrived. */
async function page(): Promise<void> {
  render(<EditWebhookPage />);
  await screen.findByRole("switch", { name: "Enabled" });
}

describe("Send from this staging site", () => {
  it("is off on a staging site until turned on, and Save sends only it", async () => {
    server.endpoint = endpoint(false);
    const user = userEvent.setup();
    await page();

    const toggle = screen.getByRole("switch", { name: SWITCH });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByText(/While off, each one is recorded as not sent\./)
    ).toBeTruthy();

    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.updateWebhook).toHaveBeenCalledWith("wh_1", {
      sendFromStaging: true,
    });
  });

  it("follows another person's change read back with the page, so a rename doesn't undo it", async () => {
    // Disabled by the site, so Enable in its notice saves and reads it back.
    server.endpoint = {
      ...endpoint(false),
      enabled: false,
      switchedOff: {
        at: "2026-12-10T10:00:00.000Z",
        reason: "503 Service Unavailable",
        missedEvents: 0,
        until: null,
        failures: 5,
        failingSince: "2026-12-09T10:00:00.000Z",
      },
    };
    const user = userEvent.setup();
    await page();
    const toggle = () => screen.getByRole("switch", { name: SWITCH });
    expect(toggle().getAttribute("aria-checked")).toBe("false");

    // Meanwhile another person switches it on; Enable reads it back.
    server.endpoint = { ...server.endpoint, sendFromStaging: true };
    const notice = await screen.findByRole("status", {
      name: "Disabled after failing",
    });
    await user.click(within(notice).getByRole("button", { name: "Enable" }));
    await waitFor(() =>
      expect(toggle().getAttribute("aria-checked")).toBe("true")
    );

    const name = screen.getByDisplayValue("Orders");
    await user.clear(name);
    await user.type(name, "Orders sync");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.updateWebhook).toHaveBeenLastCalledWith("wh_1", {
      name: "Orders sync",
    });
  });

  it("is not sent by a save that leaves it as it was", async () => {
    server.endpoint = endpoint(true);
    const user = userEvent.setup();
    await page();
    expect(
      screen.getByRole("switch", { name: SWITCH }).getAttribute("aria-checked")
    ).toBe("true");

    const name = screen.getByDisplayValue("Orders");
    await user.clear(name);
    await user.type(name, "Orders sync");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(api.updateWebhook).toHaveBeenCalledWith("wh_1", {
      name: "Orders sync",
    });
  });

  it("can't be switched by a person who may not change settings, and says who can", async () => {
    server.endpoint = endpoint(false);
    permissions.settings = false;
    await page();

    expect(
      screen.getByRole("switch", { name: SWITCH }).hasAttribute("disabled")
    ).toBe(true);
    expect(
      screen.getByText(/Only people who may change settings can switch it\./)
    ).toBeTruthy();
  });

  it.each([
    ["a local or production site", null],
    ["an older server", undefined],
  ] as const)("is not shown on %s", async (_case, sendFromStaging) => {
    server.endpoint = endpoint(sendFromStaging);
    await page();

    expect(screen.queryByRole("switch", { name: SWITCH })).toBeNull();
    expect(screen.queryByText(/This is a staging site/)).toBeNull();
  });
});
