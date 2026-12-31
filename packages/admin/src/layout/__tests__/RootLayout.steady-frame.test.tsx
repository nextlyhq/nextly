/**
 * The admin is drawn inside the host app's page, which the host's router
 * re-renders on every history change, the admin's own and its libraries'
 * included. Those re-renders stop at the admin's root: the frame renders for a
 * move the admin makes, as its route state changes, and not again for the host
 * re-rendering the page with nothing changed.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";

const publicGet = vi.fn();
const protectedGet = vi.fn();
const listGet = vi.fn();

vi.mock("@admin/lib/api/publicApi", () => ({
  publicApi: { get: (...args: unknown[]) => publicGet(...args) },
}));

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { get: (...args: unknown[]) => protectedGet(...args) },
}));

// The sidebar's collection and Single lists go out through the plain fetcher.
vi.mock("@admin/lib/api/fetcher", async () => {
  const actual = await vi.importActual<typeof import("@admin/lib/api/fetcher")>(
    "@admin/lib/api/fetcher"
  );
  return { ...actual, fetcher: (path: string) => listGet(path) };
});

vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({
    data: { isAuthenticated: true },
    isPending: false,
  }),
  authSessionKey: ["auth", "session"],
}));

// Every page is a screen that draws nothing: the pages' own code is not what
// names the tab, and loading it would fetch for data no assertion reads.
vi.mock("@admin/pages/lazy-route", () => ({
  lazyRoute: () => () => null,
}));

// The frame, counted: each render of it is one of the frame's renders.
const frame = vi.hoisted(() => ({ renders: 0 }));
vi.mock("../DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: React.ReactNode }) => {
    frame.renders += 1;
    return <>{children}</>;
  },
}));
vi.mock("@admin/context/providers/GeneralSettingsSync", () => ({
  GeneralSettingsSync: () => null,
}));
vi.mock("@admin/components/ui/toaster", () => ({ Toaster: () => null }));
vi.mock("@admin/components/features/schema-builder/RestartOverlay", () => ({
  RestartOverlay: () => null,
}));
vi.mock("@admin/components/guards/PublicRoute", () => ({
  PublicRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@admin/components/guards/PrivateRoute", () => ({
  // A confirmed session: the guard hands its frame `true`.
  PrivateRoute: ({
    children,
  }: {
    children: (confirmed: boolean) => React.ReactNode;
  }) => <>{children(true)}</>,
}));
vi.mock("@admin/components/guards/PermissionGuard", () => ({
  PermissionGuard: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

import { RootLayout } from "../RootLayout";

/** Answers the startup reads as the server does, for a site with no content. */
function answerStartup() {
  publicGet.mockImplementation((path: string) =>
    path === "/admin-meta"
      ? Promise.resolve({ logoText: "Golden Shop" } satisfies AdminBranding)
      : Promise.reject()
  );
  protectedGet.mockImplementation((path: string) =>
    path === "/admin-meta/workspace"
      ? Promise.resolve({ plugins: [] })
      : Promise.reject(new Error(`unexpected request ${path}`))
  );
  listGet.mockImplementation(() =>
    Promise.resolve({
      items: [],
      meta: { total: 0, page: 1, limit: 100, totalPages: 1 },
    })
  );
}

/** The host's page, which its router re-renders when it likes. */
let rerenderHost: () => void = () => {};
function HostPage() {
  const [, setTick] = useState(0);
  rerenderHost = () => setTick(tick => tick + 1);
  return <RootLayout />;
}

afterEach(() => {
  publicGet.mockReset();
  protectedGet.mockReset();
  listGet.mockReset();
  window.history.replaceState({}, "", "/");
});

describe("the admin's root, under a host that re-renders it", () => {
  it("does not re-render the frame when the host re-renders the page, and does for an admin move", async () => {
    answerStartup();
    window.history.replaceState({}, "", "/admin");
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <HostPage />
      </QueryClientProvider>
    );
    await waitFor(() => expect(document.title).toBe("Dashboard · Golden Shop"));

    frame.renders = 0;
    for (let i = 0; i < 5; i += 1) act(() => rerenderHost());
    expect(frame.renders).toBe(0);

    act(() => {
      window.history.pushState({}, "", "/admin/media");
    });
    await waitFor(() =>
      expect(document.title).toBe("Media Library · Golden Shop")
    );
    expect(frame.renders).toBeGreaterThan(0);
  });
});

describe("a screen drawn on its own", () => {
  // jsdom lays nothing out, so the rule is read rather than its height: a page
  // that takes the window less the admin's top bar has no bar to leave out.
  it("leaves no room for a top bar, as one inside the frame does", async () => {
    answerStartup();
    const NO_BAR = "[--admin-bar-height:0px]";
    window.history.replaceState({}, "", "/admin/approvals/one");
    frame.renders = 0;
    const { container } = render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <RootLayout />
      </QueryClientProvider>
    );
    await waitFor(() =>
      expect(document.title).toBe("Approve a request · Golden Shop")
    );
    expect(frame.renders).toBe(0);
    expect(container.innerHTML).toContain(NO_BAR);

    act(() => {
      window.history.pushState({}, "", "/admin/media");
    });
    await waitFor(() =>
      expect(document.title).toBe("Media Library · Golden Shop")
    );
    expect(frame.renders).toBeGreaterThan(0);
    expect(container.innerHTML).not.toContain(NO_BAR);
  });
});
