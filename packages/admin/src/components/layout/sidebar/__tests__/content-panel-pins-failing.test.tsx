/**
 * The Content panel keeps working when the person's pins and recent items
 * cannot be read, as when the server is out of reach: the real rows are
 * drawn, never placeholders, each still offering Pin, and the pins read is
 * sent a bounded number of times however often the panel is drawn again.
 *
 * Every row reads the pins (through `useSidebarPins`). A query that failed
 * is asked again whenever a new reader of it mounts, unless told not to, and
 * with the recent read failing as well, each row mounting sent the pins read
 * again and the panel never settled on its rows: it drew placeholders
 * without end. With the recent items answered the panel settles either way,
 * so both reads fail here. The sidebar's list hooks are the REAL ones, as in
 * `content-panel-internal-types.test.tsx`; only the reads are stood in.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetDeviceMemoryForTests } from "@admin/lib/device-memory/device-memory";

/** A collection as the admin's lists receive one, with no admin block. */
function collection(name: string, label: string) {
  return { id: name, name, label };
}

const fixtures = vi.hoisted(() => ({
  /** The general list's answer: the ordinary collection and the internal one. */
  generalList: [] as { id: string; name: string; label: string }[],
}));

const fetchContentMenu = vi.hoisted(() => vi.fn());

/** The person's reads: the pins and the recent items fail, the rest answer. */
const api = vi.hoisted(() => ({
  pinsReads: 0,
  get: (path: string): Promise<unknown> => {
    if (path === "/dashboard/pins") {
      api.pinsReads += 1;
      return Promise.reject(new Error("the pins could not be read"));
    }
    if (path.startsWith("/me/recent")) {
      return Promise.reject(new Error("the recent items could not be read"));
    }
    if (path.startsWith("/me/preferences")) {
      return Promise.resolve({
        contentFolds: [],
        contentLastList: null,
        editorPanel: "open",
      });
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  },
}));
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: (path: string) => api.get(path),
    post: () => new Promise<never>(() => {}),
    patch: () => new Promise<never>(() => {}),
    delete: () => new Promise<never>(() => {}),
  },
}));
vi.mock("@admin/services/collectionApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/collectionApi")>()),
  fetchContentMenu,
}));
// The general collections list, one page and every page, which still answers
// the plugin's internal collection. The panel's and the palette's lists must
// not read it; what the "open this document" rule and the New menu read from
// it is left as it is.
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data: { items: fixtures.generalList, meta: { hasNext: false } },
    isLoading: false,
    error: null,
  }),
  useEveryNavCollection: () => ({
    data: fixtures.generalList,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries/useSingles")>()),
  useEverySingle: () => ({ data: [] }),
}));
vi.mock("@admin/hooks/queries/useWaitingForMe", () => ({
  useWaitingScope: () => ({ data: { reviews: false, stages: 0 } }),
  // Nothing can wait for the reader here, so the Views ask for no count.
  useWaitingCount: () => ({ count: null, atLeast: false }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({}),
}));
// A reader who may read and create in every collection and Single, so
// nothing below is left out for want of a permission.
vi.mock("@admin/hooks/useCurrentUserPermissions", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >("@admin/hooks/useCurrentUserPermissions");
  const capabilities = actual.buildCapabilities([], true, {
    isSuperAdmin: true,
    validUntil: null,
    entities: {},
  });
  return {
    ...actual,
    useCurrentUserPermissions: () => ({
      capabilities,
      content: { isLoading: false, hasAnswer: true },
      hasPermission: () => true,
      canAccessCollection: () => true,
    }),
  };
});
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
  // The row's Pin control, as a button carrying its own name.
  SidebarMenuAction: ({
    children,
    showOnHover: _showOnHover,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    showOnHover?: boolean;
  }) => <button {...props}>{children}</button>,
  useSidebar: () => ({ state: "expanded", isMobile: false }),
}));

import { ContentPanel } from "../ContentPanel";

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

const POSTS = collection("posts", "Posts");

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetDeviceMemoryForTests();
  api.pinsReads = 0;
  fixtures.generalList = [POSTS];
  fetchContentMenu.mockReset();
  fetchContentMenu.mockResolvedValue({
    collections: [POSTS],
    singles: [],
    groups: [
      { kind: "collections", items: [{ kind: "collection", slug: "posts" }] },
    ],
  });
});

afterEach(cleanup);

describe("the Content panel, when the pins and the recent items cannot be read", () => {
  it("draws its real rows, each offering Pin, and sends the pins read a bounded number of times across redraws", async () => {
    const client = newClient();
    const panel = () => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ContentPanel hasCollections hasSingles isActive={() => false} />
        </TooltipProvider>
      </QueryClientProvider>
    );
    const view = render(panel());
    const nav = () => screen.getByRole("navigation", { name: "Content" });

    // The real row, not the placeholders drawn while the panel waits.
    await waitFor(() =>
      expect(within(nav()).getByRole("link", { name: /Posts/ })).toBeTruthy()
    );
    expect(within(nav()).queryAllByTestId("panel-ghost-row")).toHaveLength(0);
    // Nothing reads as pinned, so the row still offers Pin.
    expect(
      within(nav()).getByRole("button", { name: "Pin Posts" })
    ).toBeTruthy();

    // Drawn again several times: the failed read is not sent again each time.
    const afterFirst = api.pinsReads;
    for (let i = 0; i < 5; i++) view.rerender(panel());
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(within(nav()).queryAllByTestId("panel-ghost-row")).toHaveLength(0);
    expect(afterFirst).toBeGreaterThan(0);
    expect(api.pinsReads).toBeLessThanOrEqual(afterFirst + 1);
  });
});
