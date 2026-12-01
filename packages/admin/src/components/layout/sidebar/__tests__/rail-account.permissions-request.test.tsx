/**
 * Nothing at the rail's foot reads the reader's permissions: the Inbox counts
 * the reader's own notices, and Help and the account menu are every reader's.
 * So the foot asks for none, on a cold load and as the shell draws it again,
 * whether or not the Inbox is offered, and its first paint never waits on a
 * permissions round trip.
 *
 * The permissions hook is the real one, so a request it sent would be counted;
 * only the network below it is replaced.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";
import type {
  CapabilitiesResponse,
  UserPermissionsResponse,
} from "@admin/types/permissions";

/** What the workspace answers: whether a plugin hides the Inbox, which decides whether it is offered. */
const workspace = vi.hoisted(() => ({ hideInbox: false }));

const server = vi.hoisted(() => ({
  asked: [] as string[],
  /** Held until released, for the permissions requests. */
  permissionsGate: Promise.resolve() as Promise<void>,
}));

const SUPER_ADMIN: UserPermissionsResponse = {
  permissions: [],
  isSuperAdmin: true,
  roles: ["super-admin"],
};

const EVERYTHING: CapabilitiesResponse = {
  isSuperAdmin: true,
  validUntil: null,
  entities: {},
};

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: async (path: string) => {
      server.asked.push(path);
      const route = path.split("?")[0];
      if (route === "/me/permissions") {
        await server.permissionsGate;
        return SUPER_ADMIN;
      }
      if (route === "/me/capabilities") return EVERYTHING;
      // The Inbox counts the reader's own unread notices, and asks for
      // nothing else until it is opened.
      if (route === "/notices/count") return { total: 0, alerts: 0 };
      throw new Error(`unexpected request ${path}`);
    },
  },
}));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ route: { routeType: "private" } }),
}));
vi.mock("@admin/hooks/useLocaleParam", () => ({
  useLocaleParam: () => undefined,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  // The workspace answer is in; it offers the Inbox unless a plugin hides it.
  useBranding: () =>
    ({
      plugins: workspace.hideInbox
        ? [
            {
              name: "@acme/p",
              collections: [],
              header: { hide: ["notifications"] },
            },
          ]
        : [],
      showBuilder: true,
    }) as AdminBranding,
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
  }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: null }),
}));
vi.mock("@admin/hooks/useLogout", () => ({
  useLogout: () => () => {},
}));
// Help and the account menu are the real ones, so a permissions read added
// to either would be counted here too.

import { RailAccount } from "../RailAccount";

afterEach(() => {
  server.asked.length = 0;
  workspace.hideInbox = false;
});

describe("the rail's account foot on a cold load", () => {
  it("draws the Inbox while the reader's permissions are unanswered, and asks for none", async () => {
    // Held, so a foot that waited on them would never draw.
    server.permissionsGate = new Promise(() => {});
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });

    render(
      <QueryClientProvider client={client}>
        <RailAccount />
      </QueryClientProvider>
    );

    expect(await screen.findByRole("button", { name: "Inbox" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Help" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "User profile menu" })
    ).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(server.asked).not.toContain("/me/permissions");
  });

  it("asks for no permissions where the Inbox is hidden, drawn and drawn again", async () => {
    // A plugin hides the Inbox, and no plugin adds a control.
    workspace.hideInbox = true;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const foot = (
      <QueryClientProvider client={client}>
        <RailAccount />
      </QueryClientProvider>
    );

    // Drawn, and drawn again, as the shell redraws it.
    const avatar = () =>
      screen.findByRole("button", { name: "User profile menu" });
    const { unmount } = render(foot);
    expect(await avatar()).toBeInTheDocument();
    unmount();
    render(foot);
    expect(await avatar()).toBeInTheDocument();
    await waitFor(() => expect(client.isFetching()).toBe(0));

    expect(server.asked).not.toContain("/me/permissions");
  });
});
