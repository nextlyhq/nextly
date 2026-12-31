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
const providers = vi.hoisted(() => ({ current: [] as unknown[] }));

vi.mock("@admin/hooks/queries/useEmailProviders", () => ({
  useSendingSettings: () => ({ data: settings.current, isSuccess: true }),
  useEmailProviders: () => ({
    data: { data: providers.current },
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
  providers.current = [];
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
    // A provider that sends is the default, so the test inbox is reached.
    providers.current = [
      {
        id: "p1",
        name: "Harbor mail",
        type: "smtp",
        fromEmail: "hello@harborcafe.com",
        fromName: null,
        configuration: {},
        isDefault: true,
        isActive: true,
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z",
      },
    ];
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

describe("the Log provider as the default, outside development", () => {
  const LOG_DEFAULT = {
    id: "p1",
    name: "Log",
    type: "log",
    fromEmail: "web@example.com",
    fromName: null,
    configuration: {},
    isDefault: true,
    isActive: true,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  };

  it.each([
    ["a local site", { environment: "local", route: "log" }],
    [
      "a staging site with no test inbox",
      { environment: "staging", route: "log" },
    ],
  ] as const)(
    "is no problem on %s, whose rule writes to the log anyway",
    (_name, rule) => {
      providers.current = [LOG_DEFAULT];
      settings.current = withRule(rule);
      render(<SendingOverview />);
      expect(screen.queryByText("Email is being logged, not sent")).toBeNull();
    }
  );

  it.each([
    ["a production site", { environment: "production", route: "normal" }],
    ["an older server", undefined],
  ] as const)("is still a problem on %s", (_name, rule) => {
    providers.current = [LOG_DEFAULT];
    settings.current = withRule(rule);
    render(<SendingOverview />);
    expect(screen.getByText("Email is being logged, not sent")).toBeTruthy();
  });
});

describe("a staging site's test inbox, by whether a provider sends", () => {
  const STAGING = {
    environment: "staging",
    route: "catch-all",
    address: "qa@harborcafe.com",
  } as const;
  const provider = (type: string) => ({
    id: "p1",
    name: "Harbor mail",
    type,
    fromEmail: "hello@harborcafe.com",
    fromName: null,
    configuration: {},
    isDefault: true,
    isActive: true,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  });

  it("promises the test inbox where a provider that sends is the default", () => {
    providers.current = [provider("smtp")];
    settings.current = withRule(STAGING);
    render(<SendingOverview />);
    expect(screen.getByRole("status").textContent).toBe(
      "This is a staging site: email goes to qa@harborcafe.com."
    );
  });

  it.each([
    ["no provider", []],
    ["the Log provider", [provider("log")]],
  ] as const)(
    "says it goes there once one sends, with %s as the default",
    (_name, list) => {
      providers.current = [...list];
      settings.current = withRule(STAGING);
      render(<SendingOverview />);
      expect(screen.getByRole("status").textContent).toBe(
        "This is a staging site: email goes to qa@harborcafe.com once a provider that sends is the default."
      );
    }
  );
});
