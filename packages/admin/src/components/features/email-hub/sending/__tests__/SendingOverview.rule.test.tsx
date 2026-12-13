// @vitest-environment jsdom
/**
 * The Sending tab says which rule of the site's environment applies to every
 * email: written to the log on a local site, to the test inbox on a staging
 * site, to the log on a staging site with none, and nothing on a production
 * site, which sends as addressed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type {
  EmailRule,
  SendingSettings,
} from "@admin/services/emailProviderApi";

import { SendingOverview } from "../SendingOverview";

const settings = vi.hoisted(() => ({
  current: undefined as SendingSettings | undefined,
}));

vi.mock("@admin/hooks/queries/useEmailProviders", () => ({
  useSendingSettings: () => ({ data: settings.current, isSuccess: true }),
  useEmailProviders: () => ({
    data: { data: [] },
    isSuccess: true,
    isError: false,
    refetch: vi.fn(),
  }),
}));

function withRule(rule: EmailRule | null | undefined): SendingSettings {
  return {
    from: null,
    codeProvider: null,
    development: false,
    ...(rule === undefined ? {} : { rule }),
  };
}

beforeEach(() => {
  settings.current = withRule(undefined);
});

describe("the Sending tab's rule", () => {
  it.each([
    [
      "a local site",
      { environment: "local", route: "log" },
      "This is a local site: email is written to the log.",
    ],
    [
      "a staging site with a test inbox",
      {
        environment: "staging",
        route: "catch-all",
        address: "qa@harborcafe.com",
      },
      "This is a staging site: email goes to qa@harborcafe.com.",
    ],
    [
      "a staging site with none",
      { environment: "staging", route: "log" },
      "This is a staging site: email is written to the log until a test inbox is set.",
    ],
  ] as const)("says it on %s, as a status", (_name, rule, sentence) => {
    settings.current = withRule(rule);
    render(<SendingOverview />);
    expect(screen.getByRole("status").textContent).toBe(sentence);
  });

  it.each([
    ["a production site", { environment: "production", route: "normal" }],
    ["a rule not known", null],
    ["an older server", undefined],
  ] as const)("says nothing on %s", (_name, rule) => {
    settings.current = withRule(rule);
    render(<SendingOverview />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/This is a .* site/)).toBeNull();
  });
});
