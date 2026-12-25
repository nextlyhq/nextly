/**
 * Whether the Content panel's Views offer "Waiting for my review", end to end
 * through the admin's own review scope (`useWaitingScope`): on a site with no
 * workflow, never, and without asking; on a site with a workflow, only to a
 * person who can ever review something there, as the server's scope for them
 * says, with the number the waiting list counts. A person a workflow can never
 * wait for is not offered a link that always opens an empty list.
 *
 * The site's workspace answer (which entities a workflow holds) and the
 * server's reads are stood in; the scope hook, the waiting count and the panel
 * are the real ones.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MY_PREFERENCES_PATH } from "@admin/hooks/queries/useMyPreferences";
import { resetDeviceMemoryForTests } from "@admin/lib/device-memory/device-memory";
import { CONTENT_VIEW_COUNTS_PATH } from "@admin/services/contentViewsApi";

const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

/** The site's workspace answer, and the server's review reads for the person. */
const site = vi.hoisted(() => ({
  /** The entities a workflow holds on the site; none on a site without one. */
  workflowEntities: [] as string[],
  scope: vi.fn(),
  waiting: vi.fn(),
}));
vi.mock("@admin/services/workflowApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/workflowApi")>()),
  fetchWaitingScope: site.scope,
  fetchWaitingForMe: site.waiting,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ workflowEntities: site.workflowEntities }),
  useBrandingStatus: () => ({
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
    retry: () => {},
  }),
}));
vi.mock("@admin/hooks/queries/useContentMenu", async importOriginal => ({
  ...(await importOriginal<object>()),
  useContentMenuGroups: () => ({ data: [], isPending: false, isError: false }),
}));
vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useSidebarCollectionList: () => ({
    items: [],
    data: { items: [] },
    isLoading: false,
    isComplete: true,
    error: null,
    isPinned: () => false,
    togglePin: () => {},
  }),
  useSidebarSingleList: () => ({
    items: [],
    isLoading: false,
    isComplete: true,
    error: null,
    isPinned: () => false,
    togglePin: () => {},
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >("@admin/hooks/useCurrentUserPermissions");
  return {
    ...actual,
    useCurrentUserPermissions: () => ({
      hasPermission: () => true,
      canAccessCollection: () => true,
      capabilities: { canViewReleases: false },
    }),
  };
});
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<object>()),
  useEveryNavCollection: () => ({ data: [] }),
}));
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => ({
  ...(await importOriginal<object>()),
  useEverySingle: () => ({ data: [] }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en" }),
}));
vi.mock("@admin/components/ui/link", () => ({
  Link: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("../index", () => ({
  SidebarMenu: ({ children }: { children: React.ReactNode }) => (
    <ul>{children}</ul>
  ),
  SidebarMenuItem: ({ children }: { children: React.ReactNode }) => (
    <li>{children}</li>
  ),
  SidebarMenuButton: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  SidebarMenuAction: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  useSidebar: () => ({ state: "expanded", isMobile: false }),
}));

import { ContentPanel } from "../ContentPanel";

/** The waiting list's first page of one row, counting `total`. */
const waitingPage = (total: number) => ({
  items: [],
  meta: {
    total,
    page: 1,
    limit: 1,
    totalPages: total,
    hasNext: total > 1,
    hasPrev: false,
  },
});

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ContentPanel hasCollections hasSingles isActive={() => false} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The Views' row names, once the panel has drawn them. */
async function viewRows(): Promise<string[]> {
  const views = await screen.findByRole("navigation", { name: "Views" });
  return Array.from(views.querySelectorAll("a")).map(
    link => link.getAttribute("aria-label") ?? link.textContent ?? ""
  );
}

beforeEach(() => {
  resetDeviceMemoryForTests();
  api.get.mockReset();
  api.get.mockImplementation(path => {
    if (path === MY_PREFERENCES_PATH) {
      return Promise.resolve({
        contentFolds: [],
        contentLastList: null,
        editorPanel: "open",
        mediaView: "grid",
      });
    }
    if (path.startsWith("/me/recent")) return Promise.resolve({ items: [] });
    if (path === CONTENT_VIEW_COUNTS_PATH) {
      return Promise.resolve({
        drafts: { count: 0, atLeast: false },
        scheduled: null,
      });
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
  api.patch.mockReturnValue(new Promise(() => {}));
  site.workflowEntities = [];
  site.scope.mockReset();
  site.waiting.mockReset();
  site.waiting.mockResolvedValue(waitingPage(3));
});

afterEach(() => {
  cleanup();
});

describe("ContentPanel — Waiting for my review, by the site's workflows and the person", () => {
  it("is never offered on a site with no workflow, and nothing is asked", async () => {
    site.workflowEntities = [];
    renderPanel();

    expect(await viewRows()).toEqual(["Recently edited", "Drafts"]);
    expect(site.scope).not.toHaveBeenCalled();
    expect(site.waiting).not.toHaveBeenCalled();
  });

  it("is not offered, on a site with a workflow, to a person who can never review there", async () => {
    site.workflowEntities = ["posts"];
    site.scope.mockResolvedValue({ reviews: false, stages: 0 });
    renderPanel();

    await waitFor(() => expect(site.scope).toHaveBeenCalled());
    expect(await viewRows()).toEqual(["Recently edited", "Drafts"]);
    expect(site.waiting).not.toHaveBeenCalled();
  });

  it("is offered, on a site with a workflow, to a person who can review, with what waits for them", async () => {
    site.workflowEntities = ["posts"];
    site.scope.mockResolvedValue({ reviews: true, stages: 2 });
    renderPanel();

    await waitFor(async () =>
      expect(await viewRows()).toEqual([
        "Recently edited",
        "Drafts",
        "Waiting for my review, 3",
      ])
    );
    expect(site.waiting).toHaveBeenCalledWith({ page: 1, limit: 1 });
  });
});
