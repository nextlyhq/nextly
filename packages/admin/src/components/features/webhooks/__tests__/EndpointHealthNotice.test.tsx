// @vitest-environment jsdom
/**
 * An endpoint's page while it is failing, disabled by the site, and enabled
 * again with what it missed on offer. Drawn through the real query hooks and
 * the real actions hook over a small fake of the webhook REST calls, so a
 * press goes through the same mutation, invalidation and read-back the page
 * makes, and what is asserted is what the reader then sees and hears.
 *
 * The properties that separate a correct page from a plausible broken one:
 * - a disabled endpoint's page offers Enable and Send test and no resend, and
 *   says that nothing is resent unless chosen;
 * - Enable opens the offer, says it once and moves focus to it;
 * - the offer stays until it is answered (a fresh page still shows it), and
 *   is gone after either answer;
 * - while an answer is in flight both buttons refuse, so it is sent once.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestQueryClient,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import { useWebhook, webhookKeys } from "@admin/hooks/queries/useWebhooks";
import {
  markOfferJustOpened,
  useEndpointHealthActions,
} from "@admin/hooks/useEndpointHealthActions";
import { formatDateTime } from "@admin/lib/dates/format";
import type {
  ResendMissedEventsResult,
  WebhookEndpointSummary,
} from "@admin/types/webhooks";

import { EndpointHealthNotice } from "../EndpointHealthNotice";

const { api, server } = vi.hoisted(() => {
  const server: { endpoint: WebhookEndpointSummary | null } = {
    endpoint: null,
  };
  return {
    server,
    api: {
      getWebhook: vi.fn(),
      updateWebhook: vi.fn(),
      testEndpoint: vi.fn(),
      resendMissedEvents: vi.fn(),
      declineMissedEvents: vi.fn(),
    },
  };
});

vi.mock("@admin/services/webhookApi", () => ({ webhookApi: api }));

const SWITCHED_OFF_AT = "2026-11-26T21:47:00.000Z";
const ENABLED_AT = "2026-11-28T11:40:00.000Z";
const FAILING_SINCE = "2026-11-25T21:10:00.000Z";

const BASE: WebhookEndpointSummary = {
  id: "wh_1",
  name: "Stock sync",
  urlPrefix: "https://pos.example.com/hooks",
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
    at: SWITCHED_OFF_AT,
    reason: "503 Service Unavailable",
    missedEvents: 14,
    until: null,
    failures: 9,
    failingSince: FAILING_SINCE,
  },
};

function current(): WebhookEndpointSummary {
  if (server.endpoint === null) throw new Error("no endpoint seeded");
  return server.endpoint;
}

/** The page's top, as the edit page wires it. */
function Page(): React.JSX.Element | null {
  const { data } = useWebhook("wh_1");
  const actions = useEndpointHealthActions("wh_1", data ?? null);
  if (!data) return null;
  return (
    <EndpointHealthNotice
      webhook={data}
      actions={actions}
      deliveriesHref="/admin/settings/webhooks/wh_1/deliveries"
      lastFailure={null}
    />
  );
}

/** The live region the page says outcomes through. */
function spoken(): string {
  return (
    screen
      .getByTestId("endpoint-health")
      .querySelector("[aria-live='polite']")
      ?.textContent?.trim() ?? ""
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  server.endpoint = structuredClone(BASE);
  api.getWebhook.mockImplementation(async () => structuredClone(current()));
  // Enable, as the server answers it: on, the window closed, the offer open.
  api.updateWebhook.mockImplementation(
    async (_id: string, input: { enabled?: boolean }) => {
      const before = current();
      server.endpoint = {
        ...before,
        enabled: input.enabled ?? before.enabled,
        switchedOff:
          input.enabled && before.switchedOff
            ? {
                ...before.switchedOff,
                until: ENABLED_AT,
                failures: null,
                failingSince: null,
              }
            : before.switchedOff,
      };
      return structuredClone(current());
    }
  );
  api.resendMissedEvents.mockImplementation(
    async (): Promise<ResendMissedEventsResult> => {
      const missed = current().switchedOff?.missedEvents ?? 0;
      server.endpoint = { ...current(), switchedOff: null };
      return { resent: missed };
    }
  );
  api.declineMissedEvents.mockImplementation(async () => {
    server.endpoint = { ...current(), switchedOff: null };
  });
});

describe("an endpoint the site disabled", () => {
  it("says when, why and what it missed, offers Enable and Send test, and no resend", async () => {
    render(<Page />);
    const notice = await screen.findByRole("status", {
      name: "Disabled after failing",
    });
    expect(notice.textContent).toContain(formatDateTime(SWITCHED_OFF_AT));
    // The run that ended it: since when, and how many in a row.
    expect(notice.textContent).toContain(
      `Every delivery since ${formatDateTime(FAILING_SINCE)} had failed, 9 in a row, for more than a day.`
    );
    expect(notice.textContent).toContain("503 Service Unavailable");
    expect(notice.textContent).toContain("14 since it was disabled");
    expect(notice.textContent).toContain(
      "Missed events aren’t resent unless you choose to."
    );
    expect(within(notice).getByRole("button", { name: "Enable" })).toBeTruthy();
    expect(
      within(notice).getByRole("button", { name: "Send test" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Resend/ })).toBeNull();
    // Arriving, the notice's heading has focus, so it is read first and, on a
    // phone, is not scrolled away by a field further down taking focus.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(notice).getByRole("heading", { name: "Disabled after failing" })
      )
    );
  });

  it("opens the offer once enabled, with the window, says it, and moves focus to Resend", async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(await screen.findByRole("button", { name: "Enable" }));

    const offer = await screen.findByRole("status", {
      name: "Enabled. Resend the 14 missed events?",
    });
    expect(offer.textContent).toContain(
      `${formatDateTime(SWITCHED_OFF_AT)} to ${formatDateTime(ENABLED_AT)}`
    );
    const resend = within(offer).getByRole("button", {
      name: "Resend missed events (14)",
    });
    expect(
      within(offer).getByRole("button", { name: "Don’t resend" })
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(resend));
    expect(spoken()).toBe("Enabled. Resend the 14 missed events?");
    expect(api.updateWebhook).toHaveBeenCalledWith("wh_1", { enabled: true });
  });
});

describe("the resend offer", () => {
  beforeEach(() => {
    server.endpoint = {
      ...BASE,
      enabled: true,
      switchedOff: {
        ...BASE.switchedOff!,
        until: ENABLED_AT,
        failures: null,
        failingSince: null,
      },
    };
  });

  it("is still offered on a fresh page while it is unanswered, unannounced", async () => {
    render(<Page />);
    expect(
      await screen.findByRole("button", { name: "Resend missed events (14)" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Don’t resend" })).toBeTruthy();
    expect(spoken()).toBe("");
  });

  it("resends once, refusing a second press while it runs, then shows what was queued instead of the offer", async () => {
    const user = userEvent.setup();
    let finish: (result: ResendMissedEventsResult) => void = () => {};
    api.resendMissedEvents.mockImplementationOnce(
      () =>
        new Promise<ResendMissedEventsResult>(resolve => {
          finish = result => {
            server.endpoint = { ...current(), switchedOff: null };
            resolve(result);
          };
        })
    );
    render(<Page />);
    const resend = await screen.findByRole("button", {
      name: "Resend missed events (14)",
    });
    await user.click(resend);

    const pending = screen.getByRole("button", { name: "Resending…" });
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Don’t resend" })
        .getAttribute("aria-disabled")
    ).toBe("true");
    await user.click(pending);
    await user.click(screen.getByRole("button", { name: "Don’t resend" }));
    expect(api.resendMissedEvents).toHaveBeenCalledTimes(1);
    expect(api.declineMissedEvents).not.toHaveBeenCalled();

    finish({ resent: 14 });
    const done = await screen.findByRole("status", {
      name: "14 missed events queued",
    });
    expect(
      within(done).getByRole("link", { name: "View deliveries" })
    ).toBeTruthy();
    await waitFor(() => expect(spoken()).toBe("14 missed events queued."));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Resend missed events/ })
      ).toBeNull()
    );
  });

  it("declines once, sending nothing, and the offer is gone", async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(
      await screen.findByRole("button", { name: "Don’t resend" })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Resend missed events/ })
      ).toBeNull()
    );
    expect(screen.queryByRole("button", { name: "Don’t resend" })).toBeNull();
    expect(api.declineMissedEvents).toHaveBeenCalledTimes(1);
    expect(api.resendMissedEvents).not.toHaveBeenCalled();
    expect(spoken()).toContain("Missed events won’t be resent.");
  });
});

describe("an offer answered elsewhere", () => {
  beforeEach(() => {
    server.endpoint = {
      ...BASE,
      enabled: true,
      switchedOff: {
        ...BASE.switchedOff!,
        until: ENABLED_AT,
        failures: null,
        failingSince: null,
      },
    };
  });

  it("is read again when the server refuses an answer, so the stale offer goes", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const resend = await screen.findByRole("button", {
      name: "Resend missed events (14)",
    });
    // Another manager declined it meanwhile: the server holds no offer now
    // and refuses this answer.
    server.endpoint = { ...current(), switchedOff: null };
    api.resendMissedEvents.mockRejectedValueOnce(
      new Error("There are no missed events to resend.")
    );
    await user.click(resend);

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Resend missed events/ })
      ).toBeNull()
    );
    expect(screen.queryByRole("button", { name: "Don’t resend" })).toBeNull();
    expect(spoken()).toContain("Could not resend the missed events.");
  });

  it("is read again when the server refuses a decline, too", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const decline = await screen.findByRole("button", { name: "Don’t resend" });
    server.endpoint = { ...current(), switchedOff: null };
    api.declineMissedEvents.mockRejectedValueOnce(
      new Error("There are no missed events to resend.")
    );
    await user.click(decline);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Don’t resend" })).toBeNull()
    );
    expect(spoken()).toContain("Could not decline the resend.");
  });
});

describe("arriving from Enable on the list", () => {
  it("says the offer and moves focus to it even when an older read draws first", async () => {
    // The page was visited before Enable on the list, so its cached read
    // (still disabled) draws first, and the fresh one, with the offer, after.
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(webhookKeys.detail("wh_1"), structuredClone(BASE));
    server.endpoint = {
      ...BASE,
      enabled: true,
      switchedOff: {
        ...BASE.switchedOff!,
        until: ENABLED_AT,
        failures: null,
        failingSince: null,
      },
    };
    markOfferJustOpened("wh_1");
    render(<Page />, { queryClient });

    const resend = await screen.findByRole("button", {
      name: "Resend missed events (14)",
    });
    await waitFor(() => expect(document.activeElement).toBe(resend));
    expect(spoken()).toBe("Enabled. Resend the 14 missed events?");
  });
});

describe("an offer with nothing missed", () => {
  it("says nothing was missed, and its one button ends the offer without a resend", async () => {
    const user = userEvent.setup();
    server.endpoint = {
      ...BASE,
      switchedOff: { ...BASE.switchedOff!, missedEvents: 0 },
    };
    render(<Page />);
    await user.click(await screen.findByRole("button", { name: "Enable" }));
    const notice = await screen.findByRole("status", {
      name: "Enabled. No events were missed while it was disabled.",
    });
    const done = within(notice).getByRole("button", { name: "Done" });
    expect(within(notice).queryByRole("button", { name: /Resend/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(done));
    expect(spoken()).toBe(
      "Enabled. No events were missed while it was disabled."
    );

    await user.click(done);
    await waitFor(() => expect(notice).not.toBeInTheDocument());
    expect(api.declineMissedEvents).toHaveBeenCalledTimes(1);
    expect(api.resendMissedEvents).not.toHaveBeenCalled();
    expect(spoken()).toBe("Closed. Nothing was missed.");
  });
});

describe("a failing endpoint", () => {
  it("says the date it will be disabled, since when, and offers Send test", async () => {
    server.endpoint = {
      ...BASE,
      enabled: true,
      switchedOff: null,
      failing: {
        since: "2026-11-27T18:30:00.000Z",
        switchOffAt: "2026-11-28T18:30:00.000Z",
        count: 7,
      },
    };
    render(<Page />);
    const notice = await screen.findByRole("status", {
      name: `Failing: will be disabled on ${formatDateTime("2026-11-28T18:30:00.000Z")}`,
    });
    expect(notice.textContent).toContain(
      `Every delivery since ${formatDateTime("2026-11-27T18:30:00.000Z")} has failed, 7 in a row.`
    );
    expect(
      within(notice).getByRole("button", { name: "Send test" })
    ).toBeTruthy();
    expect(within(notice).queryByRole("button", { name: "Enable" })).toBeNull();
  });
});

describe("an endpoint a person disabled", () => {
  it("draws no notice", async () => {
    server.endpoint = { ...BASE, switchedOff: null };
    render(<Page />);
    await waitFor(() => expect(api.getWebhook).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId("endpoint-health")).toBeTruthy()
    );
    expect(screen.queryByRole("status", { name: /./ })).toBeNull();
  });
});
