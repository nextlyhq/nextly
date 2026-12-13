// @vitest-environment jsdom
/**
 * A template's test says which rule of the site's environment it follows,
 * before it is sent and in what it says after: written to the log on a local
 * site, whatever provider is set up, and sent to the test inbox on a staging
 * site. A production site's test reads as it always has.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TestDelivery } from "@admin/services/emailTemplateApi";

const mutate = vi.hoisted(() => vi.fn());
const delivery = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock("@admin/hooks/queries/useEmailTemplates", () => ({
  useSendTestEmailTemplate: () => ({ mutate, isPending: false }),
  useSendTestTarget: () => ({
    data: { to: "maria@harborcafe.com", delivery: delivery.current },
  }),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast,
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({
    user: { id: "u1", email: "maria@harborcafe.com" },
    isLoading: false,
    error: null,
  }),
}));

import { SendTestDialog } from "../SendTestDialog";

const LOCAL: TestDelivery = {
  provider: "Log (no delivery)",
  type: "log",
  delivers: false,
  rule: { environment: "local", route: "log" },
};
const STAGING: TestDelivery = {
  provider: "Harbor SMTP",
  type: "smtp",
  delivers: true,
  rule: {
    environment: "staging",
    route: "catch-all",
    address: "qa@harborcafe.com",
  },
};

/** The dialog, sent, with the server answering `answer`'s delivery. */
function sendWith(answer: TestDelivery): void {
  delivery.current = answer;
  mutate.mockImplementation(
    (_input: unknown, callbacks: { onSuccess: (res: unknown) => void }) =>
      callbacks.onSuccess({ success: true, delivery: answer })
  );
  render(
    <SendTestDialog
      open
      onOpenChange={() => undefined}
      templateId="t1"
      templateName="Welcome"
      sampleData={{}}
      draftOf={() => ({})}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /Send test/ }));
}

beforeEach(() => {
  mutate.mockReset();
  for (const show of Object.values(toast)) show.mockReset();
});

afterEach(cleanup);

describe("a template's test on a local site", () => {
  it("says email is written to the log, not to add a provider", () => {
    sendWith(LOCAL);
    expect(screen.getByTestId("send-test-recipient").textContent).toBe(
      "It will be written to the server log."
    );
    expect(screen.getByRole("status").textContent).toBe(
      "This is a local site: email is written to the log."
    );
    expect(screen.queryByText(/Add an email provider/)).toBeNull();
    expect(toast.warning).toHaveBeenCalledWith(
      "Test written to the server log",
      { description: "This is a local site: email is written to the log." }
    );
  });
});

describe("a template's test on a staging site", () => {
  it("says it goes to the test inbox, and to look there", () => {
    sendWith(STAGING);
    expect(screen.getByTestId("send-test-recipient").textContent).toBe(
      "It will be sent to the test inbox, qa@harborcafe.com, naming you."
    );
    expect(screen.getByRole("status").textContent).toBe(
      "This is a staging site: email goes to qa@harborcafe.com."
    );
    expect(toast.success).toHaveBeenCalledWith("Test email sent", {
      description:
        "Check qa@harborcafe.com, the test inbox, for the test email.",
    });
  });
});

describe("a template's test on a staging site with no provider to send through", () => {
  it("says nothing will be delivered, not that it went to the test inbox", () => {
    // The site's rule names the test inbox, but with no provider set up the
    // send falls back to the log, which delivers nothing.
    sendWith({
      ...STAGING,
      provider: "Log (no delivery)",
      type: "log",
      delivers: false,
    });
    expect(screen.getByTestId("send-test-log").textContent).toMatch(
      /Nothing will be delivered/
    );
    expect(screen.queryByText(/email goes to qa@harborcafe\.com/)).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(
      "Test written to the server log",
      expect.anything()
    );
  });
});

describe("a template's test on a production site", () => {
  it("reads as it always has", () => {
    sendWith({ provider: "Harbor SMTP", type: "smtp", delivers: true });
    expect(screen.getByTestId("send-test-recipient").textContent).toBe(
      "It will be sent to maria@harborcafe.com."
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Harbor SMTP")).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Test email sent", {
      description: "Check maria@harborcafe.com for the test email.",
    });
  });
});
