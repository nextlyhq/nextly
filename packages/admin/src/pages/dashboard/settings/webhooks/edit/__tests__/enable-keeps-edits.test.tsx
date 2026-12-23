// @vitest-environment jsdom
/**
 * An endpoint's page, where the notice at the top and the form below both
 * change whether the endpoint is enabled. Drawn as the page is, over a small
 * fake of the webhook REST calls, so Enable and Save go through the same
 * mutation, invalidation and read-back the page makes.
 *
 * The properties that separate a correct page from a plausible broken one:
 * - Enable in the notice moves the form's Enabled switch with it, and keeps
 *   every other unsaved edit (a corrected URL is the likely one), so it is
 *   still there to save;
 * - a save that keeps the page open (it enabled an endpoint the site had
 *   disabled, so the resend offer is answered here) leaves nothing unsaved.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { WebhookEndpointSummary } from "@admin/types/webhooks";

import EditWebhookPage from "../[id]";

const { api, server, navigateTo } = vi.hoisted(() => {
  const server: { endpoint: WebhookEndpointSummary | null } = {
    endpoint: null,
  };
  return {
    server,
    navigateTo: vi.fn(),
    api: {
      getWebhook: vi.fn(),
      updateWebhook: vi.fn(),
      listWebhookEventTypes: vi.fn(),
      testEndpoint: vi.fn(),
      resendMissedEvents: vi.fn(),
      declineMissedEvents: vi.fn(),
    },
  };
});

vi.mock("@admin/services/webhookApi", () => ({ webhookApi: api }));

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

vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo,
}));

/** The saved address's start, as the server names it; never the address. */
const OLD_PREFIX = "https://pos.example.com/";
const FIXED_URL = "https://pos.example.com/hooks/v2";
/** The server's name for FIXED_URL once saved: scheme, host, start of path. */
const FIXED_PREFIX = "https://pos.example.com/hooks/";

/** Disabled by the site a day into a run of failures, 14 events missed. */
const DISABLED: WebhookEndpointSummary = {
  id: "wh_1",
  name: "Stock sync",
  urlPrefix: OLD_PREFIX,
  enabled: false,
  eventTypes: ["entry.created"],
  headers: null,
  secretPrefix: "whsec_",
  secrets: [],
  createdBy: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  failing: null,
  switchedOff: {
    at: "2026-11-26T21:47:00.000Z",
    reason: "503 Service Unavailable",
    missedEvents: 14,
    until: null,
    failures: 9,
    failingSince: "2026-11-25T21:10:00.000Z",
  },
};

function current(): WebhookEndpointSummary {
  if (server.endpoint === null) throw new Error("no endpoint seeded");
  return server.endpoint;
}

/** The Payload URL field. */
function urlField(): HTMLInputElement {
  return screen.getByPlaceholderText(
    "Leave empty to keep the saved address"
  ) as HTMLInputElement;
}

/** The form's Enabled switch. */
function enabledSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Enabled" });
}

beforeEach(() => {
  vi.clearAllMocks();
  server.endpoint = structuredClone(DISABLED);
  api.getWebhook.mockImplementation(async () => structuredClone(current()));
  api.listWebhookEventTypes.mockResolvedValue([
    { type: "entry.created", label: "Entry created", source: "core" },
  ]);
  // A patch as the server answers it: Enable closes the window and opens
  // the offer; any other field is stored as sent.
  api.updateWebhook.mockImplementation(
    async (_id: string, input: { enabled?: boolean; url?: string }) => {
      const before = current();
      const enabling = input.enabled === true && !before.enabled;
      server.endpoint = {
        ...before,
        ...(input.url !== undefined ? { urlPrefix: FIXED_PREFIX } : {}),
        enabled: input.enabled ?? before.enabled,
        switchedOff:
          enabling && before.switchedOff
            ? {
                ...before.switchedOff,
                until: "2026-11-28T11:40:00.000Z",
                failures: null,
                failingSince: null,
              }
            : before.switchedOff,
      };
      return structuredClone(current());
    }
  );
});

describe("Enable in the notice, with unsaved edits in the form", () => {
  it("turns the form's switch on and keeps the corrected URL, still unsaved", async () => {
    const user = userEvent.setup();
    render(<EditWebhookPage />);
    const notice = await screen.findByRole("status", {
      name: "Disabled after failing",
    });
    expect(enabledSwitch().getAttribute("aria-checked")).toBe("false");

    await user.clear(urlField());
    await user.type(urlField(), FIXED_URL);
    await user.click(within(notice).getByRole("button", { name: "Enable" }));

    await screen.findByRole("status", {
      name: "Enabled. Resend the 14 missed events?",
    });
    await waitFor(() =>
      expect(enabledSwitch().getAttribute("aria-checked")).toBe("true")
    );
    expect(urlField().value).toBe(FIXED_URL);
    expect(screen.getByText("You have unsaved changes")).toBeTruthy();
    // Enable sent only itself; the URL is the person's to save.
    expect(api.updateWebhook).toHaveBeenCalledWith("wh_1", { enabled: true });
  });
});

describe("a save that keeps the page open", () => {
  it("leaves nothing unsaved after it enabled the endpoint with a new URL", async () => {
    const user = userEvent.setup();
    render(<EditWebhookPage />);
    await screen.findByRole("status", { name: "Disabled after failing" });

    await user.clear(urlField());
    await user.type(urlField(), FIXED_URL);
    await user.click(enabledSwitch());
    expect(screen.getByText("You have unsaved changes")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    // It enabled one the site had disabled, so the offer is answered here.
    await screen.findByRole("status", {
      name: "Enabled. Resend the 14 missed events?",
    });
    // What Save sent: the typed address itself, which the server seals; the
    // prefix the page then shows is the server's answer, not the request.
    expect(api.updateWebhook).toHaveBeenCalledWith(
      "wh_1",
      expect.objectContaining({ url: FIXED_URL, enabled: true })
    );
    expect(navigateTo).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByText("You have unsaved changes")).toBeNull()
    );
    // Saved: the field empties again, and the new address is named by its
    // start, as the server answers with it.
    expect(urlField().value).toBe("");
    expect(
      screen.getByText(new RegExp(`Saved address: ${FIXED_PREFIX}…`))
    ).toBeTruthy();
    expect(enabledSwitch().getAttribute("aria-checked")).toBe("true");
  });
});
