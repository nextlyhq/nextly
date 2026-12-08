/**
 * The dashboard's one-time usage data notice: drawn only when the server
 * answers a notice version owed to the person looking, with that version's
 * words, a "Review in Settings" link to the switch and a dismiss button; each
 * of the two tells the server the version was seen. Asked only for someone
 * who may change general settings, and reachable and dismissable by keyboard,
 * with focus handed to the dashboard's heading as it leaves.
 *
 * Driven through the real query hooks over a stand-in for the two routes, so
 * what is drawn is what the read answered and each dismissal is a request the
 * route received.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DASHBOARD_HEADING_ID } from "@admin/components/features/dashboard/WelcomeHeader";
import type { UsageNoticeRecord } from "@admin/services/usageDataApi";

import { UsageDataNotice } from "../UsageDataNotice";

const route = vi.hoisted(() => ({
  owed: { version: null } as UsageNoticeRecord,
  reads: 0,
  dismissals: [] as number[],
  refuse: null as Error | null,
  // While set, a dismissal waits for it: the server has not answered yet.
  pending: null as Promise<void> | null,
}));
vi.mock("@admin/services/usageDataApi", () => ({
  getUsageNotice: async () => {
    route.reads += 1;
    return route.owed;
  },
  dismissUsageNotice: async (version: number) => {
    route.dismissals.push(version);
    if (route.pending) await route.pending;
    if (route.refuse) throw route.refuse;
    route.owed = { version: null };
    return route.owed;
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
vi.mock("@admin/components/ui/toaster", () => ({ toast }));
// The admin's router, watched rather than run: the link's own navigation.
const navigation = vi.hoisted(() => ({ navigateTo: vi.fn() }));
vi.mock("@admin/lib/navigation", () => navigation);
vi.mock("@admin/lib/route-preload", () => ({ preloadRoute: () => {} }));

const TITLE = "This site now shares anonymous usage data";
const BODY =
  "From this release, the site sends Nextly a small daily summary (its version, database type, plugins and rough counts of collections and published documents) and three one-time milestones. Never your content, users or emails.";

beforeEach(() => {
  route.owed = { version: 1 };
  route.reads = 0;
  route.dismissals = [];
  route.refuse = null;
  route.pending = null;
  who.permissions = new Set(["read-settings", "update-settings"]);
});
afterEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
  navigation.navigateTo.mockReset();
});

/** The notice under the dashboard's heading, as the page draws them. */
function renderNotice() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <h1 id={DASHBOARD_HEADING_ID} tabIndex={-1}>
        Good afternoon, Ada
      </h1>
      <UsageDataNotice />
    </QueryClientProvider>
  );
}

const theNotice = () => screen.findByRole("region", { name: TITLE });
const queryNotice = () => screen.queryByRole("region", { name: TITLE });
const dismissButton = () =>
  screen.getByRole("button", { name: "Dismiss the usage data notice" });
const reviewLink = () =>
  screen.getByRole("link", { name: "Review in Settings" });

describe("the usage data notice", () => {
  it("shows the owed version's words, a link to the switch and a dismiss button", async () => {
    renderNotice();
    const notice = await theNotice();
    expect(notice.tagName).toBe("SECTION");
    expect(
      screen.getByRole("heading", { level: 2, name: TITLE })
    ).toBeInTheDocument();
    expect(screen.getByText(BODY)).toBeInTheDocument();
    expect(reviewLink()).toHaveAttribute("href", "/admin/settings#usage-data");
    expect(dismissButton()).toBeInTheDocument();
    // Named, not an alert: it must not interrupt a screen reader on load.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("draws nothing when no notice is owed", async () => {
    route.owed = { version: null };
    renderNotice();
    // The control: the read was asked and answered before judging absence.
    await waitFor(() => expect(route.reads).toBe(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(queryNotice()).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Review in Settings" })
    ).toBeNull();
  });

  it("draws nothing for a version it has no words for", async () => {
    route.owed = { version: 999 };
    renderNotice();
    await waitFor(() => expect(route.reads).toBe(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("is never asked for, nor drawn, for someone who may not change general settings", async () => {
    who.permissions = new Set(["read-settings"]);
    renderNotice();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(route.reads).toBe(0);
    expect(queryNotice()).toBeNull();
  });

  it("the dismiss button tells the route the version seen, and the notice leaves", async () => {
    const user = userEvent.setup();
    renderNotice();
    await theNotice();
    await user.click(dismissButton());
    await waitFor(() => expect(queryNotice()).toBeNull());
    expect(route.dismissals).toEqual([1]);
    expect(screen.getByRole("status")).toHaveTextContent("Notice dismissed.");
    expect(document.getElementById(DASHBOARD_HEADING_ID)).toHaveFocus();
  });

  it("leaves at once, before the server has answered the dismissal", async () => {
    let answer = () => {};
    route.pending = new Promise<void>(resolve => {
      answer = resolve;
    });
    const user = userEvent.setup();
    renderNotice();
    await theNotice();
    await user.click(dismissButton());
    await waitFor(() => expect(route.dismissals).toEqual([1]));
    // Still on its way, and the notice is already gone.
    await waitFor(() => expect(queryNotice()).toBeNull());
    answer();
    await waitFor(() => expect(queryNotice()).toBeNull());
  });

  it("following 'Review in Settings' also counts as seen, and opens the switch", async () => {
    const user = userEvent.setup();
    renderNotice();
    await theNotice();
    await user.click(reviewLink());
    await waitFor(() => expect(route.dismissals).toEqual([1]));
    expect(navigation.navigateTo).toHaveBeenCalledWith(
      "/admin/settings#usage-data"
    );
    await waitFor(() => expect(queryNotice()).toBeNull());
  });

  it("comes back, saying why, when the dismissal is refused", async () => {
    route.refuse = new Error("Service unavailable");
    const user = userEvent.setup();
    renderNotice();
    await theNotice();
    await user.click(dismissButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith(
      "The notice could not be dismissed",
      { description: "Service unavailable" }
    );
    expect(await theNotice()).toBeInTheDocument();
  });

  describe("by keyboard", () => {
    it("Tab reaches the link, then the dismiss button", async () => {
      const user = userEvent.setup();
      renderNotice();
      await theNotice();
      await user.tab();
      expect(reviewLink()).toHaveFocus();
      await user.tab();
      expect(dismissButton()).toHaveFocus();
    });

    it.each([
      ["Enter", "{Enter}"],
      ["Space", " "],
    ])(
      "%s on the dismiss button dismisses it, with focus on the heading",
      async (_key, keys) => {
        const user = userEvent.setup();
        renderNotice();
        await theNotice();
        dismissButton().focus();
        await user.keyboard(keys);
        await waitFor(() => expect(queryNotice()).toBeNull());
        expect(route.dismissals).toEqual([1]);
        // Not dropped to the page's body as the button left.
        expect(document.getElementById(DASHBOARD_HEADING_ID)).toHaveFocus();
        expect(screen.getByRole("status")).toHaveTextContent(
          "Notice dismissed."
        );
      }
    );
  });
});
