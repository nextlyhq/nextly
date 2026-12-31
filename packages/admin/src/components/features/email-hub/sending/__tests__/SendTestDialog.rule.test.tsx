// @vitest-environment jsdom
/**
 * "Send a test" promises a real email through the provider only where one
 * is sent: on a site whose environment writes every email to the log, it
 * says the test is written to the log instead.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { EmailRule } from "@admin/services/emailProviderApi";

import { SendTestDialog } from "../SendTestDialog";

const state = vi.hoisted(() => ({ rule: null as EmailRule | null }));

vi.mock("@admin/hooks/queries/useEmailProviders", () => ({
  useSendingSettings: () => ({ data: { rule: state.rule } }),
}));

// The panel is drawn by its own tests; here only the dialog's words count.
vi.mock("../LazySendTestPanel", () => ({ LazySendTestPanel: () => null }));

const PROVIDER = {
  id: "p1",
  type: "smtp",
  fromEmail: "hello@harborcafe.com",
  fromName: null,
};

function description(): string {
  render(
    <SendTestDialog
      open
      onOpenChange={() => undefined}
      provider={PROVIDER}
      providerName="Office SMTP"
      providerLabel="SMTP"
    />
  );
  return screen.getByText(/Office SMTP/).parentElement?.textContent ?? "";
}

beforeEach(() => {
  state.rule = null;
});

describe("Send a test's promise", () => {
  it.each([
    ["a local site", { environment: "local", route: "log" }],
    [
      "a staging site with no test inbox",
      { environment: "staging", route: "log" },
    ],
  ] as const)("is a test written to the log on %s", (_name, rule) => {
    state.rule = rule;
    expect(description()).toBe(
      "A test of Office SMTP, written to the log instead of sent."
    );
  });

  it.each([
    [
      "a staging site with a test inbox",
      {
        environment: "staging",
        route: "catch-all",
        address: "qa@harborcafe.com",
      },
    ],
    ["a production site", { environment: "production", route: "normal" }],
    ["a rule not known", null],
  ] as const)("is a real email on %s", (_name, rule) => {
    state.rule = rule;
    expect(description()).toBe("A real email through Office SMTP.");
  });
});
