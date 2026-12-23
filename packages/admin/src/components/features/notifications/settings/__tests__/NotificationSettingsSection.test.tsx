/**
 * Account settings › Notifications: the rows a person is offered, the words
 * under Email, the locks and their reasons, the site's own switch, the names
 * each switch is given, and saving and resetting at once.
 *
 * The admin's API client is replaced by a small server that answers with the
 * rows given and records every request, so "saves at once" is asked of what
 * was sent, not of which function ran.
 *
 * @module components/features/notifications/settings/__tests__/NotificationSettingsSection.test
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NoticeSetting } from "../notice-settings-api";

const server = vi.hoisted(() => ({
  rows: [] as NoticeSetting[],
  /** Every request, as `VERB /path body`. */
  asked: [] as string[],
  /** When set, a save or a reset answers only once it settles. */
  hold: null as Promise<void> | null,
  /**
   * Whether the site sends email, as the settings read's meta says it;
   * `undefined` answers as a server from before it was sent.
   */
  emailSetUp: true as boolean | undefined,
}));

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: vi.fn(async (path: string) => {
      server.asked.push(`GET ${path}`);
      if (path === "/notices/settings") {
        const count = server.rows.length;
        return {
          items: server.rows.map(row => ({ ...row })),
          meta: {
            total: count,
            page: 1,
            limit: Math.max(count, 1),
            totalPages: 1,
            hasNext: false,
            hasPrev: false,
            ...(server.emailSetUp === undefined
              ? {}
              : { emailSetUp: server.emailSetUp }),
          },
        };
      }
      throw new Error(`no such route: ${path}`);
    }),
    patch: vi.fn(async (path: string, body: Record<string, unknown>) => {
      server.asked.push(`PATCH ${path} ${JSON.stringify(body)}`);
      await server.hold;
      const row = server.rows.find(each => each.kind === body.kind)!;
      if (typeof body.inApp === "boolean") row.inApp = body.inApp;
      if (typeof body.email === "boolean") row.email = body.email;
      row.overridden =
        row.inApp !== row.defaults.inApp || row.email !== row.defaults.email;
      return { message: "Saved.", item: { ...row } };
    }),
    delete: vi.fn(async (path: string) => {
      server.asked.push(`DELETE ${path}`);
      await server.hold;
      for (const row of server.rows) {
        row.inApp = row.defaults.inApp;
        row.email = row.defaults.email;
        row.overridden = false;
      }
      return { message: "Reset.", reset: 1 };
    }),
  },
}));

vi.mock("@admin/components/ui/toaster", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/components/ui/toaster")
  >("@admin/components/ui/toaster");
  return { ...actual, toast: { ...actual.toast, error: vi.fn() } };
});

import { NotificationSettingsSection } from "../NotificationSettingsSection";

function row(
  kind: string,
  label: string,
  options: Partial<NoticeSetting> = {}
): NoticeSetting {
  return {
    kind,
    label,
    tab: "for-you",
    critical: false,
    inApp: true,
    email: true,
    defaults: { inApp: true, email: true },
    emailTiming: "ifUnread",
    locked: { inApp: false, email: false },
    siteEmail: "on",
    source: null,
    ...options,
    // A switch away from its default is the person's own choice.
    overridden:
      options.overridden ??
      ((options.inApp ?? true) !== (options.defaults?.inApp ?? true) ||
        (options.email ?? true) !== (options.defaults?.email ?? true)),
  };
}

const ASSIGNED = row("workflows.assigned", "Assigned to you");
const STOPPED = row("releases.stopped", "Release stopped", {
  tab: "alerts",
  critical: true,
  emailTiming: "immediate",
});
const JOBS = row("jobs.failed", "Background job failed", {
  tab: "alerts",
  emailTiming: "hourly",
});
const TRANSLATIONS = row("translations.stale", "Translations out of date", {
  emailTiming: "daily",
});
const NOT_SENDING = row("email.not-sending", "Email isn't sending", {
  tab: "alerts",
  critical: true,
  email: false,
  defaults: { inApp: true, email: false },
  emailTiming: null,
  locked: { inApp: true, email: true },
});

function wrapper(): (props: { children: ReactNode }) => ReactElement {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
    },
  });
  return ({ children }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

/**
 * The section over these rows; its unmount, and its wrapper, so a test can
 * mount it again over the same query client, as returning to the page does.
 */
function renderSection(rows: NoticeSetting[]): {
  unmount: () => void;
  again: () => void;
} {
  server.rows = rows.map(each => ({
    ...each,
    defaults: { ...each.defaults },
    locked: { ...each.locked },
  }));
  const shared = wrapper();
  const { unmount } = render(<NotificationSettingsSection />, {
    wrapper: shared,
  });
  return {
    unmount,
    again: () => {
      render(<NotificationSettingsSection />, { wrapper: shared });
    },
  };
}

/** The kinds a group's table lists, by the group's heading. */
async function kindsIn(heading: string): Promise<string[]> {
  const table = await screen.findByRole("table", { name: heading });
  return within(table)
    .getAllByRole("rowheader")
    .map(cell => cell.textContent ?? "");
}

beforeEach(() => {
  server.asked = [];
  server.hold = null;
  server.emailSetUp = true;
});

describe("the Notifications section", () => {
  it.each([
    ["an editor", [ASSIGNED], ["Assigned to you"], null],
    [
      "a super admin",
      [ASSIGNED, TRANSLATIONS, STOPPED, JOBS],
      ["Assigned to you", "Translations out of date"],
      ["Release stopped(critical)", "Background job failed"],
    ],
  ])(
    "shows %s the kinds they receive, under For you and Alerts",
    async (_, rows, forYou, alerts) => {
      renderSection(rows);
      expect(await kindsIn("For you")).toEqual(forYou);
      if (alerts === null) {
        expect(screen.queryByRole("table", { name: "Alerts" })).toBeNull();
      } else {
        expect(await kindsIn("Alerts")).toEqual(alerts);
      }
    }
  );

  it("lists a plugin's kinds under the plugin's name, after core's, each saying where it shows and its defaults", async () => {
    const billing = { plugin: "@acme/billing", label: "Billing" };
    const paid = row("acme-billing.invoice-paid", "Invoice paid", {
      source: billing,
      email: false,
      defaults: { inApp: true, email: false },
    });
    const failing = row("acme-billing.payments-failing", "Payments failing", {
      tab: "alerts",
      source: billing,
    });
    renderSection([ASSIGNED, paid, STOPPED, failing]);
    // Core's kinds keep their groups, without the plugin's.
    expect(await kindsIn("For you")).toEqual(["Assigned to you"]);
    expect(await kindsIn("Alerts")).toEqual(["Release stopped(critical)"]);
    // The plugin's, under its name, each saying which tab it is listed in.
    expect(await kindsIn("Billing")).toEqual([
      "Invoice paid(For you)",
      "Payments failing(Alerts)",
    ]);
    const tables = screen.getAllByRole("table");
    expect(
      tables.map(table => table.querySelector("caption")?.textContent)
    ).toEqual(["For you", "Alerts", "Billing"]);
    // Its defaults, as the person's switches now: in the app on, email off.
    const group = screen.getByRole("table", { name: "Billing" });
    expect(
      within(group).getByRole("switch", { name: "Invoice paid: In the app" })
    ).toBeChecked();
    expect(
      within(group).getByRole("switch", { name: "Invoice paid: Email" })
    ).not.toBeChecked();
  });

  it("lists a row from a server that sends no source as core's", async () => {
    const { source: _omitted, ...withoutSource } = ASSIGNED;
    renderSection([withoutSource]);
    expect(await kindsIn("For you")).toEqual(["Assigned to you"]);
  });

  it("says under Email how each kind is sent, in words", async () => {
    renderSection([ASSIGNED, STOPPED, JOBS, TRANSLATIONS]);
    for (const words of [
      "if unread after 1 hour",
      "at once",
      "at most hourly",
      "daily summary",
    ]) {
      expect(await screen.findByText(words)).toBeVisible();
    }
  });

  it("names each switch by its kind and channel", async () => {
    renderSection([ASSIGNED]);
    expect(
      await screen.findByRole("switch", { name: "Assigned to you: In the app" })
    ).toBeChecked();
    expect(
      screen.getByRole("switch", { name: "Assigned to you: Email" })
    ).toBeChecked();
  });

  it("saves a change at once, for the one kind", async () => {
    renderSection([ASSIGNED]);
    await userEvent.click(
      await screen.findByRole("switch", { name: "Assigned to you: Email" })
    );
    await waitFor(() =>
      expect(server.asked).toContain(
        'PATCH /notices/settings {"kind":"workflows.assigned","email":false}'
      )
    );
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Assigned to you: Email" })
      ).not.toBeChecked()
    );
  });

  it("locks a critical kind's last switch on, saying why", async () => {
    renderSection([
      {
        ...STOPPED,
        email: false,
        locked: { inApp: true, email: false },
      },
    ]);
    const inApp = await screen.findByRole("switch", {
      name: "Release stopped: In the app",
    });
    expect(inApp).toBeChecked();
    expect(inApp).toBeDisabled();
    expect(
      screen.getByText("Critical alerts always reach you one way")
    ).toBeVisible();
    expect(
      screen.getByRole("switch", { name: "Release stopped: Email" })
    ).toBeEnabled();
  });

  it("locks the Webhook disabled email on, with its own short reason, and keeps In the app free", async () => {
    renderSection([
      row("webhooks.disabled", "Webhook disabled", {
        tab: "alerts",
        emailTiming: "immediate",
        locked: { inApp: false, email: true },
        emailAlwaysReason:
          "Always sent: a disabled webhook's missed events can expire before they're resent.",
      }),
    ]);
    const email = await screen.findByRole("switch", {
      name: "Webhook disabled: Email",
    });
    expect(email).toBeChecked();
    expect(email).toBeDisabled();
    expect(
      screen.getByText(
        "Always sent: a disabled webhook's missed events can expire before they're resent."
      )
    ).toBeVisible();
    // Not the critical kinds' reason: this one is a warning.
    expect(
      screen.queryByText("Critical alerts always reach you one way")
    ).toBeNull();
    const inApp = screen.getByRole("switch", {
      name: "Webhook disabled: In the app",
    });
    expect(inApp).toBeEnabled();
    await userEvent.click(email);
    expect(server.asked.filter(each => each.startsWith("PATCH"))).toEqual([]);
  });

  it("shows a kind that can't be emailed as always in the app, with no switch to press", async () => {
    renderSection([NOT_SENDING]);
    const table = await screen.findByRole("table", { name: "Alerts" });
    expect(within(table).queryAllByRole("switch")).toEqual([]);
    expect(
      within(table).getByText("Email isn't sending: In the app:", {
        exact: false,
      }).parentElement?.textContent
    ).toContain("always");
    expect(within(table).getByText("can't email this one")).toBeVisible();
  });

  it("keeps the In the app switch for a kind that can't be emailed but isn't critical", async () => {
    // "always" is only where the server holds In the app on; here a person
    // may still turn it off.
    renderSection([
      row("forms.submitted", "New submission", {
        email: false,
        defaults: { inApp: true, email: false },
        emailTiming: null,
        locked: { inApp: false, email: true },
      }),
    ]);
    const inApp = await screen.findByRole("switch", {
      name: "New submission: In the app",
    });
    expect(inApp).toBeChecked();
    expect(inApp).toBeEnabled();
    expect(screen.queryByText("always")).toBeNull();
    expect(screen.getByText("can't email this one")).toBeVisible();
  });

  it("takes one save at a time per row: the other switch waits while one saves, and focus stays", async () => {
    let answer: () => void = () => undefined;
    server.hold = new Promise(resolve => {
      answer = resolve;
    });
    renderSection([ASSIGNED, TRANSLATIONS]);
    const email = await screen.findByRole("switch", {
      name: "Assigned to you: Email",
    });
    await userEvent.click(email);
    const inApp = screen.getByRole("switch", {
      name: "Assigned to you: In the app",
    });
    await waitFor(() => expect(inApp).toHaveAttribute("aria-disabled", "true"));
    // Unavailable, not disabled: the switch just pressed keeps focus.
    expect(email).not.toBeDisabled();
    expect(email).toHaveFocus();
    // A press while it saves sends nothing.
    await userEvent.click(inApp);
    // The change shows at once, and another kind's row is not held.
    expect(email).not.toBeChecked();
    expect(
      screen.getByRole("switch", { name: "Translations out of date: Email" })
    ).not.toHaveAttribute("aria-disabled", "true");
    answer();
    await waitFor(() =>
      expect(inApp).toHaveAttribute("aria-disabled", "false")
    );
    expect(inApp).toBeChecked();
    expect(server.asked.filter(each => each.startsWith("PATCH"))).toEqual([
      'PATCH /notices/settings {"kind":"workflows.assigned","email":false}',
    ]);
  });

  it("offers Reset where a choice is still the person's own though a later default matches it", async () => {
    // Email off by their choice, and since then off by default too.
    renderSection([
      {
        ...ASSIGNED,
        email: false,
        defaults: { inApp: true, email: false },
        overridden: true,
      },
    ]);
    expect(
      await screen.findByRole("button", { name: "Reset to defaults" })
    ).toHaveAttribute("aria-disabled", "false");
  });

  it("offers Reset only once no row's change is still saving", async () => {
    let answer: () => void = () => undefined;
    server.hold = new Promise(resolve => {
      answer = resolve;
    });
    renderSection([{ ...ASSIGNED, email: false, overridden: true }]);
    await userEvent.click(
      await screen.findByRole("switch", { name: "Assigned to you: In the app" })
    );
    const reset = screen.getByRole("button", { name: "Reset to defaults" });
    await waitFor(() => expect(reset).toHaveAttribute("aria-disabled", "true"));
    // Pressed while the save is out, it sends nothing.
    await userEvent.click(reset);
    expect(server.asked).not.toContain("DELETE /notices/settings");
    answer();
    await waitFor(() =>
      expect(reset).toHaveAttribute("aria-disabled", "false")
    );
  });

  it("holds every switch while Reset saves", async () => {
    let answer: () => void = () => undefined;
    server.hold = new Promise(resolve => {
      answer = resolve;
    });
    renderSection([
      { ...ASSIGNED, email: false, overridden: true },
      TRANSLATIONS,
    ]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Reset to defaults" })
    );
    const other = screen.getByRole("switch", {
      name: "Translations out of date: Email",
    });
    await waitFor(() => expect(other).toHaveAttribute("aria-disabled", "true"));
    // Pressed while Reset is out, it sends nothing.
    await userEvent.click(other);
    expect(server.asked.filter(each => each.startsWith("PATCH"))).toEqual([]);
    answer();
    await waitFor(() =>
      expect(other).toHaveAttribute("aria-disabled", "false")
    );
  });

  it("holds every switch while a Reset sent before the section came back still saves", async () => {
    let answer: () => void = () => undefined;
    server.hold = new Promise(resolve => {
      answer = resolve;
    });
    const section = renderSection([
      { ...ASSIGNED, email: false, overridden: true },
      TRANSLATIONS,
    ]);
    await userEvent.click(
      await screen.findByRole("button", { name: "Reset to defaults" })
    );
    // Away from the section and back while the Reset is still out.
    section.unmount();
    section.again();
    const other = await screen.findByRole("switch", {
      name: "Translations out of date: Email",
    });
    await waitFor(() => expect(other).toHaveAttribute("aria-disabled", "true"));
    // A change sent now could land before the Reset and be removed by it.
    await userEvent.click(other);
    expect(server.asked.filter(each => each.startsWith("PATCH"))).toEqual([]);
    answer();
    await waitFor(() =>
      expect(other).toHaveAttribute("aria-disabled", "false")
    );
  });

  it.each([
    ["off", "Turned off for this site"],
    ["partly-off", "Turned off for some workflows"],
  ] as const)(
    "says where the site turned the email %s",
    async (siteEmail, words) => {
      renderSection([{ ...ASSIGNED, siteEmail }]);
      expect(await screen.findByText(words)).toBeVisible();
    }
  );

  it("says nothing of the site where it leaves the email on", async () => {
    renderSection([ASSIGNED]);
    await screen.findByRole("table", { name: "For you" });
    expect(screen.queryByText(/Turned off for/)).toBeNull();
  });

  it("says Email isn't set up on this site in each kind's Email cell, with no Email switch, where the site sends no email", async () => {
    server.emailSetUp = false;
    renderSection([
      ASSIGNED,
      // As the server reads a critical kind where no email goes.
      { ...STOPPED, locked: { inApp: true, email: false } },
      { ...ASSIGNED, kind: "workflows.mentioned", label: "Mentioned" },
    ]);
    // Once per kind, in place of its switch.
    expect(
      await screen.findAllByText("Email isn't set up on this site")
    ).toHaveLength(3);
    expect(screen.queryAllByRole("switch", { name: /: Email$/ })).toEqual([]);
    // Nor how the email would go, since none goes.
    expect(screen.queryByText("if unread after 1 hour")).toBeNull();
    expect(screen.queryByText("at once")).toBeNull();
    // The words sit in the Email column, one row each.
    const forYou = screen.getByRole("table", { name: "For you" });
    for (const each of within(forYou).getAllByRole("row").slice(1)) {
      expect(within(each).getAllByRole("cell")[1]?.textContent).toBe(
        "Email isn't set up on this site"
      );
    }
    // In the app is untouched for a kind that is not critical: a switch,
    // free to press.
    for (const name of [
      "Assigned to you: In the app",
      "Mentioned: In the app",
    ]) {
      const inApp = screen.getByRole("switch", { name });
      expect(inApp).toBeChecked();
      expect(inApp).toBeEnabled();
    }
  });

  it("locks a critical kind's In the app on where the site sends no email, saying why, and leaves other kinds free", async () => {
    server.emailSetUp = false;
    renderSection([
      ASSIGNED,
      // As the server reads it there: In the app on and locked, with the
      // person's Email still on, since no email goes.
      { ...STOPPED, locked: { inApp: true, email: false } },
    ]);
    const critical = await screen.findByRole("switch", {
      name: "Release stopped: In the app",
    });
    expect(critical).toBeChecked();
    expect(critical).toBeDisabled();
    // Its own reason, beside it in its row: not the one-way reason, which
    // would point at an Email that sends nothing.
    const row = critical.closest("tr")!;
    expect(
      within(row).getByText(
        "Critical alerts always reach your Inbox while email isn't set up on this site"
      )
    ).toBeVisible();
    expect(
      screen.queryByText("Critical alerts always reach you one way")
    ).toBeNull();
    const plain = screen.getByRole("switch", {
      name: "Assigned to you: In the app",
    });
    expect(plain).toBeChecked();
    expect(plain).toBeEnabled();
    // The locked switch saves nothing when pressed.
    await userEvent.click(critical);
    expect(server.asked.filter(each => each.startsWith("PATCH"))).toEqual([]);
  });

  it("locks a critical kind's In the app on where the site turned its email off, saying why", async () => {
    server.emailSetUp = true;
    renderSection([
      // As the server reads it while the kind's site switch is off ("Email
      // system alerts", say): In the app on and locked, Email left as chosen.
      {
        ...STOPPED,
        siteEmail: "off",
        locked: { inApp: true, email: false },
      },
    ]);
    const critical = await screen.findByRole("switch", {
      name: "Release stopped: In the app",
    });
    expect(critical).toBeDisabled();
    const row = critical.closest("tr")!;
    expect(
      within(row).getByText(
        "Critical alerts always reach your Inbox while their email is turned off for this site"
      )
    ).toBeVisible();
    expect(within(row).getByText("Turned off for this site")).toBeVisible();
    expect(
      screen.queryByText("Critical alerts always reach you one way")
    ).toBeNull();
  });

  it.each([
    ["sends email", true],
    ["predates saying so", undefined],
  ] as const)(
    "offers the Email switches where the server %s",
    async (_, emailSetUp) => {
      server.emailSetUp = emailSetUp;
      renderSection([ASSIGNED, STOPPED]);
      expect(
        await screen.findByRole("switch", { name: "Assigned to you: Email" })
      ).toBeChecked();
      expect(
        screen.getByRole("switch", { name: "Release stopped: Email" })
      ).toBeChecked();
      expect(screen.getByText("if unread after 1 hour")).toBeVisible();
      expect(screen.queryByText("Email isn't set up on this site")).toBeNull();
    }
  );

  it("puts every kind back at its defaults, offered only once one differs", async () => {
    renderSection([{ ...ASSIGNED, email: false, overridden: true }]);
    const reset = await screen.findByRole("button", {
      name: "Reset to defaults",
    });
    expect(reset).toHaveAttribute("aria-disabled", "false");
    await userEvent.click(reset);
    await waitFor(() =>
      expect(server.asked).toContain("DELETE /notices/settings")
    );
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Assigned to you: Email" })
      ).toBeChecked()
    );
    expect(
      screen.getByRole("button", { name: "Reset to defaults" })
    ).toHaveAttribute("aria-disabled", "true");
  });
});
