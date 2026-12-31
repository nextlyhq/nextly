/**
 * The environment mark while a full-window view hides the admin's top bar, as
 * a document view and the page builder's editor do:
 *
 * - on production, not held, the calm "Live" label is in the view's own bar,
 *   where the view places the admin's `EnvironmentBarMark`, and nowhere else;
 * - on a held staging site, the red strip is above the window still, with
 *   "HELD", and the view's bar draws nothing of its own;
 * - with no view hiding it, the label is in the admin's top bar (the control).
 *
 * The view stands in for the page builder's editor: it asks for the header
 * to be hidden, as `DocumentViewBody` does, and draws a bar with the mark at
 * its start, as the editor's does. The header is the admin's own.
 *
 * @module layout/__tests__/DashboardLayout.environment-mark.test
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { JSX, ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const fetched = vi.hoisted(() => ({ answer: undefined as unknown }));

vi.mock("@admin/lib/api/fetcher", async () => {
  const actual = await vi.importActual<typeof import("@admin/lib/api/fetcher")>(
    "@admin/lib/api/fetcher"
  );
  return { ...actual, fetcher: async () => fetched.answer };
});
vi.mock("@admin/components/layout/sidebar/DualSidebar", () => ({
  DualSidebar: () => <nav aria-label="Rail" />,
}));
vi.mock("@admin/components/layout/sidebar", () => ({
  SidebarProvider: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@admin/components/layout/sidebar/RailAccount", () => ({
  RailAccount: () => null,
}));
vi.mock("@admin/context/providers/MediaProvider", () => ({
  MediaProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({}),
}));
vi.mock("@admin/components/shared/ThemeAwareLogo", () => ({
  ThemeAwareLogo: () => null,
}));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ pathname: "/admin/collections/pages/1" }),
}));

const { DashboardLayout } = await import("../DashboardLayout");
const { useSuppressAdminChrome } = await import(
  "@admin/components/layout/ChromeSuppression"
);
const { EnvironmentBarMark } = await import(
  "@admin/components/features/environments/EnvironmentMark"
);

// The drawn mark is its own lazily loaded module: loaded once here, so each
// wait is for the answer, not for the module's first transform.
beforeAll(async () => {
  await import("@admin/components/features/environments/EnvironmentMarkView");
});

afterEach(cleanup);

/** The site's facts, as the held route answers them. */
const site = (environment: string) => ({
  environment,
  source: "config",
  runMode: "next start",
  label: null,
  stamp: null,
  defaults: { email: "normal", webhooks: "normal", search: "normal" },
  changedDefaults: [],
  sends: { email: "normal", emailNeedsTestInbox: false, webhooks: "normal" },
});

const LIVE = { held: false, site: site("production") };
const HELD_STAGING = {
  held: true,
  environment: "staging",
  source: "config",
  reason: {
    kind: "differs-from-stamp",
    stamped: "production",
    environment: "staging",
  },
  sameDatabase: false,
  waiting: [],
  adopt: { may: false, ask: [] },
  site: site("staging"),
};

/** A full-window view: it hides the header and draws its own bar. */
function DocumentViewStandIn(): JSX.Element {
  useSuppressAdminChrome({
    layers: ["subSidebar", "header", "pageFrame"],
    canExit: false,
  });
  return (
    <div role="toolbar" aria-label="Editor bar">
      <EnvironmentBarMark />
      <span>About us</span>
    </div>
  );
}

function draw(answer: unknown, page: JSX.Element): void {
  fetched.answer = answer;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <DashboardLayout>{page}</DashboardLayout>
    </QueryClientProvider>
  );
}

/** The bar placement's button, wherever it is drawn. */
const liveLabels = () =>
  screen.queryAllByRole("button", { name: /^Environment: Live/ });

describe("the environment mark while a view hides the top bar", () => {
  it("shows production's Live label in the view's own bar, and only there", async () => {
    draw(LIVE, <DocumentViewStandIn />);
    const bar = screen.getByRole("toolbar", { name: "Editor bar" });
    await waitFor(() =>
      expect(
        within(bar).getByRole("button", {
          name: "Environment: Live. Open details",
        })
      ).toBeVisible()
    );
    // The admin's top bar is gone, and with it no second label.
    expect(document.querySelector("header")).toBeNull();
    expect(liveLabels()).toHaveLength(1);
    expect(document.querySelector("[data-environment-strip]")).toBeNull();
  });

  it("keeps a held staging site's red strip above the window, and draws nothing in the view's bar", async () => {
    draw(HELD_STAGING, <DocumentViewStandIn />);
    await waitFor(() =>
      expect(document.querySelector("[data-environment-strip]")).not.toBeNull()
    );
    const strip = document.querySelector("[data-environment-strip]")!;
    expect(strip.getAttribute("data-environment-strip")).toBe("held");
    expect(strip).toHaveTextContent("Staging HELD");
    expect(document.querySelector("header")).toBeNull();
    const bar = screen.getByRole("toolbar", { name: "Editor bar" });
    expect(within(bar).queryByRole("button")).toBeNull();
  });

  it("shows the Live label in the admin's own top bar where no view hides it", async () => {
    draw(LIVE, <p>Posts</p>);
    await waitFor(() => expect(liveLabels()).toHaveLength(1));
    const header = document.querySelector("header");
    expect(header).not.toBeNull();
    expect(header!.contains(liveLabels()[0]!)).toBe(true);
  });
});
