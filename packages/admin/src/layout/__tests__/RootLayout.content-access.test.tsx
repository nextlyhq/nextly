/**
 * The layout's part in what the admin offers for each collection and Single:
 * it asks the server's answer again when the schema changes elsewhere, telling
 * the editor once that their unsaved changes stay, and it hands a content
 * route's entity to the guard, which decides the route from that answer rather
 * than from a permission slug.
 *
 * Heavy neighbours (branding, plugin registry, restart overlay, toaster, the
 * private-route chrome) are stubbed to passthroughs: what is under test is
 * the layout's own wiring.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CURRENT_USER_CAPABILITIES_KEY } from "@admin/hooks/current-user-access";

const mockRoute = vi.fn();
// The toast a schema change raises, watched: the rest of the UI package is the real one.
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/ui")>()),
  toast: { info: toastInfo },
}));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => mockRoute(),
}));

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  BrandingProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  // The layout's translations read the plugins' catalogs from branding.
  useBranding: () => ({}),
}));

// The tab title's provider reads branding and the open collection; neither is
// under test here, and RootLayout.document-title.test.tsx covers its wiring.
vi.mock("@admin/context/providers/DocumentTitleProvider", () => ({
  DocumentTitleProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("../DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@admin/context/providers/GeneralSettingsSync", () => ({
  GeneralSettingsSync: () => null,
}));

vi.mock("@admin/components/ui/toaster", () => ({
  Toaster: () => null,
}));

vi.mock("@admin/components/shared/plugin-page-registrar", () => ({
  PluginPageRegistrar: () => null,
}));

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

const guardProps = vi.fn();
vi.mock("@admin/components/guards/PermissionGuard", () => ({
  PermissionGuard: (props: { children: React.ReactNode }) => {
    guardProps(props);
    return <>{props.children}</>;
  },
}));

import { RootLayout } from "../RootLayout";

function RouteScreen() {
  return <span>route-screen</span>;
}

function renderAt(route: Record<string, unknown>) {
  mockRoute.mockReturnValue({
    route: {
      Component: RouteScreen,
      params: {},
      searchParams: {},
      requiresBuilder: false,
      ...route,
    },
    isHydrated: true,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RootLayout />
    </QueryClientProvider>
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RootLayout and what the user may do with content", () => {
  it("asks the server's answer again when the schema changes elsewhere", async () => {
    const client = renderAt({ routeType: "public" });
    const refetch = vi.spyOn(client, "refetchQueries");

    window.dispatchEvent(new Event("nextly:schema-updated"));

    // The answer on screen, asked afresh in place of any request under way;
    // schema-change-invalidation.test.tsx covers that the screen stays open.
    await waitFor(() =>
      expect(refetch).toHaveBeenCalledWith(
        { queryKey: CURRENT_USER_CAPABILITIES_KEY, type: "active" },
        { cancelRefetch: true }
      )
    );
  });

  it("tells the editor once, for a burst of schema changes, that unsaved changes stay", async () => {
    toastInfo.mockClear();
    renderAt({ routeType: "public" });

    window.dispatchEvent(new Event("nextly:schema-updated"));
    window.dispatchEvent(new Event("nextly:schema-updated"));

    await waitFor(() => expect(toastInfo).toHaveBeenCalledTimes(2));
    for (const [message, options] of toastInfo.mock.calls) {
      expect(message).toContain("unsaved changes stay");
      // One toast: the second replaces the first under the same id.
      expect(options).toMatchObject({ id: "schema-updated" });
    }
  });

  it("hands a content route's entity to the guard", () => {
    const entityAccess = { slug: "posts", action: "read" };
    renderAt({
      routeType: "private",
      requiredPermission: "read-posts",
      accessSubject: "collection",
      entityAccess,
    });

    expect(guardProps).toHaveBeenCalledWith(
      expect.objectContaining({ entity: entityAccess })
    );
  });
});

describe("RootLayout and an owners-only route", () => {
  it("guards a route that asks for an owner and names no grant, telling the guard so", () => {
    renderAt({ routeType: "private", superAdminOnly: true });
    expect(guardProps).toHaveBeenCalledWith(
      expect.objectContaining({ superAdminOnly: true })
    );
  });

  it("leaves a route asking neither unguarded, as before", () => {
    // The control: the guard above is there for the owner rule, not for
    // every private route.
    renderAt({ routeType: "private" });
    expect(guardProps).not.toHaveBeenCalled();
  });
});
