/**
 * Settings › General › Usage data: the "Share anonymous usage data" switch,
 * its one line and "What we collect", and nothing else (no site ID, no last
 * summary). It saves at once through its own route, shows off and locked
 * while a server variable is set, naming it, and is read-only for someone
 * who may not change general settings.
 *
 * Driven through the real query hooks over a stand-in for the route, so what
 * is shown is what the route answered and each change is a request the route
 * received.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UsageDataRecord } from "@admin/services/usageDataApi";

import { UsageDataSection } from "../UsageDataSection";

const route = vi.hoisted(() => ({
  record: undefined as unknown as UsageDataRecord,
  readFails: false,
  reads: 0,
  changes: [] as Array<{ enabled: boolean }>,
  refuse: null as Error | null,
}));
vi.mock("@admin/services/usageDataApi", () => ({
  getUsageData: async () => {
    route.reads += 1;
    if (route.readFails) throw new Error("Service unavailable");
    return route.record;
  },
  updateUsageData: async (data: { enabled: boolean }) => {
    route.changes.push(data);
    if (route.refuse) throw route.refuse;
    route.record = { ...route.record, enabled: data.enabled, via: "settings" };
    return route.record;
  },
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
const who = vi.hoisted(() => ({ permissions: new Set<string>() }));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => who.permissions.has(slug),
  }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast,
}));

const ON: UsageDataRecord = {
  enabled: true,
  lockedBy: null,
  changedAt: null,
  via: null,
};
const SITE_ID = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  route.record = ON;
  route.readFails = false;
  route.reads = 0;
  route.changes = [];
  route.refuse = null;
  who.permissions = new Set(["read-settings", "update-settings"]);
});
afterEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
});

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <UsageDataSection />
    </QueryClientProvider>
  );
}

const theSwitch = () =>
  screen.findByRole("switch", { name: "Share anonymous usage data" });

describe("the Usage data section", () => {
  it("shows the switch on, its line and the docs link, under a 'Usage data' section", async () => {
    renderSection();
    const control = await theSwitch();
    expect(control).toBeChecked();
    expect(control).toBeEnabled();
    expect(
      screen.getByRole("region", { name: "Usage data" })
    ).toBeInTheDocument();
    expect(screen.getByText("On")).toBeInTheDocument();
    expect(control).toHaveAccessibleDescription(
      expect.stringContaining(
        "Counts like how many collections you have, never your content, users or emails."
      )
    );
    const docs = screen.getByRole("link", { name: /What we collect/ });
    expect(docs).toHaveAttribute(
      "href",
      "https://nextlyhq.com/docs/telemetry#a-running-nextly-site"
    );
  });

  it("shows no site ID and no summary", async () => {
    route.record = { ...ON, changedAt: "2026-12-08T10:00:00.000Z" };
    const { container } = renderSection();
    await theSwitch();
    expect(container.textContent).not.toMatch(/site ID|summary/i);
    expect(container.textContent).not.toContain(SITE_ID);
  });

  it("says off sends nothing", async () => {
    route.record = { ...ON, enabled: false };
    renderSection();
    expect(await theSwitch()).not.toBeChecked();
    expect(
      screen.getByText("Off. This site sends nothing.")
    ).toBeInTheDocument();
  });

  it("saves a change at once, with no Save button, and says so", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(await theSwitch());
    await waitFor(() => expect(route.changes).toEqual([{ enabled: false }]));
    await waitFor(async () => expect(await theSwitch()).not.toBeChecked());
    expect(toast.success).toHaveBeenCalledWith("Usage data turned off", {
      description: "This site sends nothing from now on.",
    });
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();

    await user.click(await theSwitch());
    await waitFor(() =>
      expect(route.changes).toEqual([{ enabled: false }, { enabled: true }])
    );
    // Turning it on only confirms it: nothing is sent yet, so the toast says
    // nothing about when a summary goes out.
    expect(toast.success).toHaveBeenLastCalledWith("Usage data turned on");
    expect(JSON.stringify(toast.success.mock.calls)).not.toMatch(/summary/i);
  });

  it("goes back to the stored value when the change is refused, naming why", async () => {
    const user = userEvent.setup();
    route.refuse = new Error("Usage data is locked on the server.");
    renderSection();
    await user.click(await theSwitch());
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith("Usage data was not changed", {
      description: "Usage data is locked on the server.",
    });
    expect(await theSwitch()).toBeChecked();
  });

  it.each(["NEXTLY_TELEMETRY_DISABLED", "DO_NOT_TRACK"] as const)(
    "shows off and locked while %s is set, naming it, whatever is stored",
    async variable => {
      route.record = { ...ON, enabled: true, lockedBy: variable };
      renderSection();
      const control = await theSwitch();
      expect(control).not.toBeChecked();
      expect(control).toBeDisabled();
      const why = `Off because ${variable} is set on the server.`;
      expect(screen.getByText(variable).closest("p")).toHaveTextContent(why);
      expect(control).toHaveAccessibleDescription(expect.stringContaining(why));
      // The state words are not drawn beside a locked switch.
      expect(screen.queryByText("On")).toBeNull();
    }
  );

  it("is read-only, and says why, for someone who may not change general settings", async () => {
    const user = userEvent.setup();
    who.permissions = new Set(["read-settings"]);
    renderSection();
    const control = await theSwitch();
    expect(control).toBeChecked();
    expect(control).toBeDisabled();
    expect(control).toHaveAccessibleDescription(
      expect.stringContaining(
        "Only people who can change general settings can change this."
      )
    );
    await user.click(control);
    expect(route.changes).toEqual([]);
  });
});

describe("before and without an answer", () => {
  it("says it is loading, then shows the switch", async () => {
    renderSection();
    expect(screen.getByText("Loading usage data…")).toBeInTheDocument();
    await theSwitch();
    expect(screen.queryByText("Loading usage data…")).toBeNull();
  });

  it("says the switch could not be read, drawing no switch", async () => {
    route.readFails = true;
    renderSection();
    expect(
      await screen.findByText(
        "Usage data could not be read. Reload the page to try again."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("the #usage-data link", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("lands on the section and moves focus to the switch", async () => {
    window.history.replaceState(null, "", "/admin/settings#usage-data");
    const { container } = renderSection();
    const control = await theSwitch();
    await waitFor(() => expect(control).toHaveFocus());
    expect(container.querySelector("#usage-data")).toContainElement(control);
  });

  it("focuses the section itself while the switch is locked, which Tab skips", async () => {
    route.record = { ...ON, lockedBy: "DO_NOT_TRACK" };
    window.history.replaceState(null, "", "/admin/settings#usage-data");
    const { container } = renderSection();
    await theSwitch();
    const anchor = container.querySelector("#usage-data");
    await waitFor(() => expect(anchor).toHaveFocus());
  });

  it("moves focus when the link is followed on the page already open", async () => {
    renderSection();
    const control = await theSwitch();
    expect(control).not.toHaveFocus();
    window.history.replaceState(null, "", "/admin/settings#usage-data");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(control).toHaveFocus());
  });

  it("moves no focus without the link", async () => {
    renderSection();
    const control = await theSwitch();
    // Settled: the section has drawn its switch and nothing else is pending.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(control).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });
});

describe("the switch by keyboard", () => {
  it("is reached by Tab after the docs link, and Space turns it off", async () => {
    const user = userEvent.setup();
    renderSection();
    const control = await theSwitch();
    await user.tab();
    expect(screen.getByRole("link", { name: /What we collect/ })).toHaveFocus();
    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(" ");
    await waitFor(() => expect(route.changes).toEqual([{ enabled: false }]));
    await waitFor(async () => expect(await theSwitch()).not.toBeChecked());
    // Focus stays on the switch once it has saved.
    expect(await theSwitch()).toHaveFocus();
  });

  it("while locked, Tab passes over it and nothing can turn it on", async () => {
    const user = userEvent.setup();
    route.record = { ...ON, lockedBy: "NEXTLY_TELEMETRY_DISABLED" };
    renderSection();
    const control = await theSwitch();
    await user.tab();
    expect(screen.getByRole("link", { name: /What we collect/ })).toHaveFocus();
    await user.tab();
    expect(control).not.toHaveFocus();
    await user.keyboard(" ");
    expect(route.changes).toEqual([]);
  });
});
