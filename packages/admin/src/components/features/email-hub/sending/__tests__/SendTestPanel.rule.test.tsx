// @vitest-environment jsdom
/**
 * A provider's test says which rule of the site's environment it follows:
 * before it is sent, in place of where a test goes, and after, in what
 * happened to it. A production site's test reads as it always has.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type {
  EmailRule,
  TestProviderResult,
} from "@admin/services/emailProviderApi";

import { SendTestPanel } from "../SendTestPanel";

const state = vi.hoisted(() => ({
  rule: null as EmailRule | null,
  result: { success: true } as TestProviderResult,
}));

vi.mock("@admin/hooks/queries/useEmailProviders", () => ({
  useSendingSettings: () => ({
    data: {
      from: null,
      codeProvider: null,
      development: false,
      rule: state.rule,
    },
  }),
  useTestProvider: () => ({
    isPending: false,
    mutate: (
      _input: unknown,
      callbacks: { onSuccess: (result: TestProviderResult) => void }
    ) => callbacks.onSuccess(state.result),
  }),
}));

vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: { email: "maria@harborcafe.com" } }),
}));

const RESEND = {
  id: "p1",
  type: "resend",
  fromEmail: "hello@harborcafe.com",
  fromName: null,
};

beforeEach(() => {
  state.rule = null;
  state.result = { success: true, to: "maria@harborcafe.com" };
});

async function sendTest(): Promise<string> {
  render(<SendTestPanel provider={RESEND} providerLabel="Resend" />);
  await userEvent.click(screen.getByRole("button", { name: "Send a test" }));
  return screen.getByRole("status").textContent ?? "";
}

describe("a provider's test on a local site", () => {
  const LOCAL: EmailRule = { environment: "local", route: "log" };

  it("says before it is sent that email is written to the log, and what is logged", () => {
    state.rule = LOCAL;
    render(<SendTestPanel provider={RESEND} providerLabel="Resend" />);
    expect(
      screen.getByText("This is a local site: email is written to the log.")
    ).toBeTruthy();
    expect(
      screen.queryByText("A test always goes to your own address.")
    ).toBeNull();
    expect(screen.getByText("What is logged")).toBeTruthy();
  });

  it("says after that it was written to the log, not that Resend took it", async () => {
    state.rule = LOCAL;
    state.result = { success: true, to: "maria@harborcafe.com", rule: LOCAL };
    const said = await sendTest();
    expect(said).toContain("The test email was written to the log, not sent.");
    expect(said).toContain(
      "This is a local site: email is written to the log."
    );
    expect(said).not.toContain("Resend accepted");
  });
});

describe("a provider's test on a staging site", () => {
  const STAGING: EmailRule = {
    environment: "staging",
    route: "catch-all",
    address: "qa@harborcafe.com",
  };

  it("says it goes to the test inbox, and to look there for it", async () => {
    state.rule = STAGING;
    state.result = { success: true, to: "qa@harborcafe.com", rule: STAGING };
    const said = await sendTest();
    expect(
      screen.getAllByText(
        /This is a staging site: email goes to qa@harborcafe\.com\./
      )
    ).toHaveLength(2);
    expect(said).toContain("Resend accepted the test email.");
    expect(said).toContain("Check that inbox for the test");
  });
});

describe("a test of the Log provider on a staging site with a test inbox", () => {
  it("doesn't promise the test inbox, which Log never reaches", () => {
    state.rule = {
      environment: "staging",
      route: "catch-all",
      address: "qa@harborcafe.com",
    };
    render(
      <SendTestPanel
        provider={{ ...RESEND, type: "log" }}
        providerLabel="Log (no delivery)"
      />
    );
    expect(screen.queryByText(/email goes to qa@harborcafe\.com/)).toBeNull();
    expect(screen.getByText("What is logged")).toBeTruthy();
  });
});

describe("a provider's test on a production site", () => {
  it("reads as it always has", async () => {
    state.rule = { environment: "production", route: "normal" };
    const said = await sendTest();
    expect(
      screen.getByText("A test always goes to your own address.")
    ).toBeTruthy();
    expect(said).toContain("Resend accepted the test email.");
    expect(said).toContain("Check maria@harborcafe.com;");
  });
});
