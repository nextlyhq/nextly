/**
 * Settings › Environments rendered from the server's answer, for each
 * environment, held and not, with a default the config changed, for a reader
 * who may change settings and one who may not.
 *
 * The plausible broken page: the wrong environment's words (a staging site
 * said to write email to the log), a test inbox or webhook switches drawn on
 * a site that has neither, a changed default shown as the environment's own,
 * Release offered while the site is held, controls offered to a reader who
 * may not change settings, and a held reason worded apart from the banner's.
 * And a change said to the person even where reading the page again redraws
 * the section it was made in: a word said by the section alone is lost then.
 */
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({
  permissions: new Set<string>(),
  search: "noindex" as string | undefined,
  webhooks: [] as Array<Record<string, unknown>>,
  webhooksFailed: false,
  refetched: 0,
  fetch: vi.fn(),
  said: vi.fn(),
}));

// The server, for the cases that change something; the others never ask.
vi.mock("@admin/lib/api/fetcher", () => ({
  fetcher: (path: string, init?: RequestInit) => held.fetch(path, init),
}));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toast: { success: held.said, error: held.said },
}));

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => held.permissions.has(slug),
  }),
}));
vi.mock("@admin/components/features/dashboard/use-search-check", () => ({
  useSearchCheck: (enabled: boolean) => (enabled ? held.search : undefined),
}));
vi.mock("@admin/hooks/queries/useWebhooks", () => ({
  useWebhooks: () =>
    held.webhooksFailed
      ? {
          data: undefined,
          isError: true,
          error: new Error("The server could not be reached."),
          refetch: () => {
            held.refetched += 1;
          },
        }
      : { data: held.webhooks, isError: false },
  useUpdateWebhook: () => ({ mutate: vi.fn(), isPending: false }),
}));

import {
  EnvironmentsSettings,
  EnvironmentsSettingsView,
} from "../EnvironmentsSettings";
import { parseEnvironmentSettings } from "../environments-settings-model";

const ADMIN = [
  "read-settings",
  "update-settings",
  "read-webhooks",
  "update-webhooks",
];
const READER = ["read-settings", "read-webhooks"];

/**
 * A time on the reader's own clock, as the server sends it: the page draws
 * times on the reader's clock, so the words are the same in every time zone.
 */
function at(
  year: number,
  month: number,
  dayOfMonth: number,
  hours: number,
  minutes: number
): string {
  return new Date(year, month - 1, dayOfMonth, hours, minutes).toISOString();
}

/** The server's answer for a site in `environment`, not held. */
function answer(
  environment: "local" | "staging" | "production",
  more: Record<string, unknown> = {}
): Record<string, unknown> {
  const defaults = {
    local: { email: "log", webhooks: "off", search: "noindex" },
    staging: {
      email: "catch-all",
      webhooks: "one-by-one",
      search: "noindex-no-sitemap",
    },
    production: { email: "normal", webhooks: "normal", search: "normal" },
  }[environment];
  return {
    environment,
    source: "config",
    hostSetting: null,
    databaseOnThisMachine: null,
    runMode: "next start",
    label: environment === "staging" ? "QA" : null,
    stamp: {
      environment,
      stampedAt: at(2026, 11, 14, 10, 2),
      project:
        environment === "local" ? null : { host: "vercel", id: "prj_harbor" },
    },
    adoptedFrom: null,
    held: { held: false },
    defaults,
    changedDefaults: [],
    testInbox:
      environment === "staging" ? { address: "qa@harborcafe.com" } : null,
    heldSends:
      environment === "production"
        ? null
        : [
            {
              id: "0123456789abcdef0123456789abcdef",
              title: "December newsletter",
              recipients: 2140,
              dueAt: at(2026, 12, 6, 9, 0),
              words: { one: "newsletter", other: "newsletters" },
            },
          ],
    ...more,
  };
}

/** A production copy started as staging: held, with what waits. */
const HELD_STAGING = {
  held: true,
  environment: "staging",
  source: "config",
  runMode: null,
  reason: {
    kind: "differs-from-stamp",
    stamped: "production",
    environment: "staging",
  },
  sameDatabase: false,
  waiting: [
    { kind: "email", count: 3 },
    { kind: "webhook-delivery", count: 12 },
    {
      kind: "bulk-send",
      count: 1,
      words: { one: "newsletter", other: "newsletters" },
    },
    {
      kind: "plugin",
      count: 2,
      words: { one: "search ping", other: "search pings" },
    },
  ],
  adopt: { may: false, ask: ["Sara Malik"] },
};

function draw(answered: unknown, permissions: string[] = ADMIN) {
  held.permissions = new Set(permissions);
  const settings = parseEnvironmentSettings(answered);
  if (settings === null) throw new Error("the answer could not be read");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EnvironmentsSettingsView
        settings={settings}
        mayChange={permissions.includes("update-settings")}
      />
    </QueryClientProvider>
  );
}

/** A section by its heading. */
function section(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

/** A fact's value and hints, by its name, within `region`. */
function fact(region: HTMLElement, name: string): HTMLElement {
  const term = within(region).getByText(name, { selector: "dt" });
  const value = term.nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`no value for ${name}`);
  return value;
}

beforeEach(() => {
  held.search = "noindex";
  held.webhooksFailed = false;
  held.refetched = 0;
  held.fetch.mockReset();
  held.said.mockReset();
  held.webhooks = [
    {
      id: "wh-1",
      name: "Rebuild storefront",
      urlPrefix: "api.vercel.com/v1/integrations/deploy/…",
      sendFromStaging: true,
    },
    {
      id: "wh-2",
      name: "New orders to Slack",
      urlPrefix: "hooks.slack.com/services/…",
      sendFromStaging: false,
    },
  ];
});

describe("Settings › Environments", () => {
  it("a staging site: its tag and source, its stamp, the staging defaults, the test inbox, each webhook's switch and the held newsletter", () => {
    draw(answer("staging"));
    const site = section("This site");
    expect(
      within(fact(site, "Environment")).getByRole("img", {
        name: "Environment: Staging",
      })
    ).toBeInTheDocument();
    expect(fact(site, "Environment")).toHaveTextContent(
      "Set by NEXTLY_ENV=staging on the server"
    );
    expect(fact(site, "Label")).toHaveTextContent("QA");
    expect(fact(site, "Stamp")).toHaveTextContent(
      "Staging · 14 Nov 2026, 10:02Project: prj_harbor (Vercel)."
    );
    expect(fact(site, "Held")).toHaveTextContent(
      "NoThe deploy and the stamp agree."
    );
    expect(fact(site, "Who may copy and adopt")).toHaveTextContent(
      "Admins and super admins"
    );

    const defaults = section("Safety defaults in effect");
    expect(fact(defaults, "Email")).toHaveTextContent(
      "All email, staff email included, goes to the test inbox below"
    );
    expect(fact(defaults, "Webhooks")).toHaveTextContent(
      "Off, except those switched on below"
    );
    expect(fact(defaults, "Search engines")).toHaveTextContent(
      "Asked to stay away (noindex)"
    );
    expect(fact(defaults, "Sitemap")).toHaveTextContent("Not served");
    expect(
      within(defaults).queryByText("Changed in config")
    ).not.toBeInTheDocument();

    expect(
      within(section("Test inbox")).getByLabelText("Send every email to")
    ).toHaveValue("qa@harborcafe.com");
    expect(
      within(section("Test inbox")).getByRole("button", { name: "Save" })
    ).toBeEnabled();

    const hooks = section("Webhooks from this staging site");
    expect(
      within(hooks).getByRole("switch", {
        name: "Send from this staging site Rebuild storefront",
      })
    ).toBeChecked();
    expect(
      within(hooks).getByRole("switch", {
        name: "Send from this staging site New orders to Slack",
      })
    ).not.toBeChecked();

    const sends = section("Held newsletters and scheduled sends");
    expect(sends).toHaveTextContent(
      "December newsletterTo 2,140 people · was due 6 Dec, 09:00"
    );
    expect(
      within(sends).getByRole("button", { name: "Release December newsletter" })
    ).toBeEnabled();
    expect(sends).toHaveTextContent(
      "Release sends it under this site's email rule: to the test inbox."
    );
  });

  it("a local site: written to the log, webhooks off, a sitemap, and no test inbox or webhook switches", () => {
    draw(
      answer("local", {
        source: "database-location",
        databaseOnThisMachine: true,
        runMode: "next dev",
      })
    );
    expect(fact(section("This site"), "Environment")).toHaveTextContent(
      "From where the database is: on this machine, running under next dev"
    );
    expect(fact(section("This site"), "Stamp")).toHaveTextContent(
      "Project: none (this machine)."
    );
    const defaults = section("Safety defaults in effect");
    expect(fact(defaults, "Email")).toHaveTextContent(
      "Written to the log (local site)"
    );
    expect(fact(defaults, "Webhooks")).toHaveTextContent(
      "Off: not sent on local sites"
    );
    expect(fact(defaults, "Sitemap")).toHaveTextContent("Served");
    expect(screen.queryByRole("region", { name: "Test inbox" })).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Webhooks from this staging site" })
    ).toBeNull();
    expect(section("Held newsletters and scheduled sends")).toHaveTextContent(
      "Release sends it under this site's email rule: written to the log."
    );
  });

  it("the live site: a plain Live tag, everything sent and indexed, and nothing held back", () => {
    draw(
      answer("production", {
        source: "host",
        hostSetting: "VERCEL_ENV=production",
      })
    );
    const site = section("This site");
    expect(
      within(site).getByRole("img", { name: "Environment: Live" })
    ).toBeInTheDocument();
    expect(fact(site, "Environment")).toHaveTextContent(
      "From Vercel: VERCEL_ENV=production"
    );
    expect(fact(site, "Who may copy and adopt")).toHaveTextContent(
      "Super adminsOnly super admins can adopt a copy as live."
    );
    const defaults = section("Safety defaults in effect");
    expect(fact(defaults, "Email")).toHaveTextContent("Sent normally");
    expect(fact(defaults, "Search engines")).toHaveTextContent("Indexed");
    expect(fact(defaults, "Newsletters and scheduled sends")).toHaveTextContent(
      "Sent"
    );
    expect(defaults).toHaveTextContent(
      "This is the live site, so nothing is held back."
    );
    expect(
      screen.queryByRole("region", {
        name: "Held newsletters and scheduled sends",
      })
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "Test inbox" })).toBeNull();
  });

  it("a held staging copy: HELD on the tag, the banner's words and count, Release off, and webhooks said to wait", () => {
    draw(
      answer("staging", {
        held: HELD_STAGING,
        stamp: {
          environment: "production",
          stampedAt: at(2026, 9, 2, 9, 14),
          project: { host: "vercel", id: "prj_harbor" },
        },
      }),
      ["read-settings", "update-settings", "read-webhooks"]
    );
    const site = section("This site");
    expect(
      within(site).getByRole("img", { name: "Environment: Staging, held" })
    ).toHaveTextContent("StagingHELD");
    expect(fact(site, "Stamp")).toHaveTextContent(
      "Live · 2 Sep 2026, 09:14 · project prj_harbor (Vercel)The deploy and the stamp disagree, so the site is held."
    );
    const heldFact = fact(site, "Held");
    expect(heldFact).toHaveTextContent("Held: nothing is sent");
    expect(heldFact).toHaveTextContent(
      "This database was stamped live. This deploy says staging."
    );
    expect(heldFact).toHaveTextContent(
      "Waiting: 3 emails · 12 webhook deliveries · 1 newsletter · 2 search pings"
    );
    expect(heldFact).toHaveTextContent(
      "Only admins and super admins can adopt this copy. Ask Sara Malik."
    );
    expect(section("Webhooks from this staging site")).toHaveTextContent(
      "While the site is held, no webhook is sent, whatever its switch says."
    );
    for (const name of [
      "Send from this staging site Rebuild storefront",
      "Send from this staging site New orders to Slack",
    ]) {
      expect(screen.getByRole("switch", { name })).toBeDisabled();
    }
    const sends = section("Held newsletters and scheduled sends");
    expect(
      within(sends).getByRole("button", { name: "Release December newsletter" })
    ).toBeDisabled();
    expect(
      within(sends).getByRole("button", { name: "Discard December newsletter" })
    ).toBeEnabled();
    expect(sends).toHaveTextContent(
      "Nothing can be released while the site is held."
    );
  });

  it("a staging site whose config sends email normally: the change marked, the default it replaced, and the test inbox said unused", () => {
    draw(
      answer("staging", {
        defaults: {
          email: "normal",
          webhooks: "one-by-one",
          search: "noindex-no-sitemap",
        },
        changedDefaults: ["email"],
      })
    );
    const email = fact(section("Safety defaults in effect"), "Email");
    expect(email).toHaveTextContent("Sent normally");
    expect(within(email).getByText("Changed in config")).toBeInTheDocument();
    expect(email).toHaveTextContent(
      "Staging's default: all email, staff email included, to the test inbox."
    );
    expect(
      within(
        fact(section("Safety defaults in effect"), "Webhooks")
      ).queryByText("Changed in config")
    ).toBeNull();
    expect(section("Test inbox")).toHaveTextContent(
      "Not used now: this site's config sends email normally."
    );
    expect(section("Held newsletters and scheduled sends")).toHaveTextContent(
      "Release sends it under this site's email rule: normally (changed in config)."
    );
  });

  it("a site whose pages can be indexed: the warning, as System health says it", () => {
    held.search = "indexable";
    draw(answer("staging"));
    const search = fact(section("Safety defaults in effect"), "Search engines");
    expect(search).toHaveTextContent(
      "Pages can be indexed: the site's Proxy isn't installed, so pages don't send noindex."
    );
    expect(within(search).getByText("Warning")).toBeInTheDocument();
  });

  it("a reader who may not change settings: the same page, read-only", () => {
    draw(answer("staging"), READER);
    expect(
      screen.getByText(
        "You can see these settings. Only admins and super admins can change them."
      )
    ).toBeInTheDocument();
    const inbox = section("Test inbox");
    expect(within(inbox).getByLabelText("Send every email to")).toHaveAttribute(
      "readonly"
    );
    expect(within(inbox).queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      within(section("Held newsletters and scheduled sends")).queryByRole(
        "button"
      )
    ).toBeNull();
    for (const toggle of screen.getAllByRole("switch")) {
      expect(toggle).toBeDisabled();
    }
  });

  it("a staging site whose webhooks could not be read: says so and offers to try again, never loading for ever", async () => {
    held.webhooksFailed = true;
    draw(answer("staging"));
    const hooks = section("Webhooks from this staging site");
    expect(hooks).toHaveTextContent("The webhooks could not be loaded.");
    expect(hooks).not.toHaveTextContent("Loading webhooks");
    within(hooks).getByRole("button", { name: "Try again" }).click();
    expect(held.refetched).toBe(1);
  });

  it("a bad NEXTLY_ENV: no environment, named as written", () => {
    draw(
      answer("staging", {
        held: {
          ...HELD_STAGING,
          reason: {
            kind: "unknown-environment-value",
            value: "prod",
            allowed: ["local", "staging", "production"],
          },
        },
      })
    );
    const environment = fact(section("This site"), "Environment");
    expect(
      within(environment).getByRole("img", {
        name: "Environment: No environment, held",
      })
    ).toBeInTheDocument();
    expect(environment).toHaveTextContent(
      "NEXTLY_ENV is “prod”, which isn't an environment."
    );
  });

  it("draws nothing it can't read: an answer from another version is no page", () => {
    expect(parseEnvironmentSettings({ environment: "preview" })).toBeNull();
    expect(parseEnvironmentSettings(null)).toBeNull();
  });

  /**
   * The page as it is mounted, on a server that stores what it is sent: each
   * change is read back, as the page reads it after every change.
   */
  function serve(stored: Record<string, unknown>) {
    held.permissions = new Set(ADMIN);
    held.fetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/environment/test-inbox") {
        const { address } = JSON.parse(String(init?.body)) as {
          address: string | null;
        };
        stored.testInbox = { address };
        return { message: "Test inbox saved." };
      }
      if (path.startsWith("/environment/held-sends/")) {
        stored.heldSends = null;
        return { message: "December newsletter released." };
      }
      if (path === "/environment/settings") return answer("staging", stored);
      // The held banner's answer, slower than the page's own.
      if (path === "/environment/held") {
        await new Promise(resolve => setTimeout(resolve, 50));
        return { held: false };
      }
      throw new Error(`nothing serves ${path}`);
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HeldBannerAnswer />
        <EnvironmentsSettings />
      </QueryClientProvider>
    );
  }

  /** The held banner's read, as the layout keeps it mounted above the page. */
  function HeldBannerAnswer(): null {
    useQuery({
      queryKey: ["environment", "held"],
      queryFn: () => held.fetch("/environment/held") as Promise<unknown>,
    });
    return null;
  }

  it("says a test inbox was saved, though the page read again draws the field afresh", async () => {
    serve({});
    const field = await screen.findByLabelText("Send every email to");
    fireEvent.change(field, { target: { value: "inbox@harborcafe.com" } });
    fireEvent.click(
      within(section("Test inbox")).getByRole("button", { name: "Save" })
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Send every email to")).toHaveValue(
        "inbox@harborcafe.com"
      )
    );
    // Drawn afresh from what is stored: the field the change was typed in is gone.
    await waitFor(() => expect(field.isConnected).toBe(false));
    await waitFor(() =>
      expect(held.said).toHaveBeenCalledWith("Test inbox saved.")
    );
  });

  it("says a held send was released, though the page read again has no held sends to show", async () => {
    serve({
      defaults: { email: "normal", webhooks: "normal", search: "normal" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Release December newsletter" })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", {
          name: "Held newsletters and scheduled sends",
        })
      ).toBeNull()
    );
    await waitFor(() =>
      expect(held.said).toHaveBeenCalledWith("December newsletter released.")
    );
  });
});
