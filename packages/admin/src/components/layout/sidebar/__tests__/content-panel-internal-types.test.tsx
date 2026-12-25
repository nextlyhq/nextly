/**
 * The Content panel and the command palette list what the content-menu read
 * answers, and nothing the general collections list adds: a plugin's internal
 * collection that list still answers ("Form uploads") is in neither.
 *
 * Unlike `content-panel.test.tsx`, the sidebar's list hooks are the REAL
 * ones, so the panel is fed through the read it actually makes. Only the
 * content-menu fetch is stood in, and the general list (`useCollections`,
 * and `useEveryNavCollection`, which walks its every page) is made to answer
 * the internal collection beside the ordinary one: a panel or a palette that
 * went back to reading the general list would list "Form uploads" here.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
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
  SidebarMenuAction: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  useSidebar: () => ({ state: "expanded", isMobile: false }),
}));

import { usePaletteResults } from "@admin/components/shared/command-palette/use-palette-results";

import { ContentPanel } from "../ContentPanel";

const POSTS = collection("posts", "Posts");
const FORM_UPLOADS = collection("form-uploads", "Form uploads");
const HOMEPAGE = { id: "homepage", slug: "homepage", label: "Homepage" };

/**
 * The read's answer for these types, with the headings a server that sets no
 * groups arranges over them: Collections, then Singles, each by label.
 */
function menu(
  collections: Array<{ name: string; label: string }>,
  singles: Array<{ slug: string; label: string }>
) {
  const byLabel = <T extends { label: string }>(items: T[]) =>
    [...items].sort((a, b) => a.label.localeCompare(b.label));
  return {
    collections,
    singles,
    groups: [
      ...(collections.length > 0
        ? [
            {
              kind: "collections",
              items: byLabel(collections).map(c => ({
                kind: "collection",
                slug: c.name,
              })),
            },
          ]
        : []),
      ...(singles.length > 0
        ? [
            {
              kind: "singles",
              items: byLabel(singles).map(single => ({
                kind: "single",
                slug: single.slug,
              })),
            },
          ]
        : []),
    ],
  };
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPanel() {
  return render(
    <QueryClientProvider client={newClient()}>
      <TooltipProvider>
        <ContentPanel hasCollections hasSingles isActive={() => false} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The panel's headings and links, in document order, as drawn. */
function outline(): string[] {
  const nav = screen.getByRole("navigation", { name: "Content" });
  return Array.from(nav.querySelectorAll<HTMLElement>("button, a")).flatMap(
    element => (element.closest("[hidden]") ? [] : [element.textContent ?? ""])
  );
}

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={newClient()}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetDeviceMemoryForTests();
  fetchContentMenu.mockReset();
  fixtures.generalList = [POSTS, FORM_UPLOADS];
  // The server leaves the internal collection out of the content menu.
  fetchContentMenu.mockResolvedValue(menu([POSTS], [HOMEPAGE]));
});

afterEach(cleanup);

describe("the Content panel, from the content-menu read", () => {
  it("lists the content menu's collections and Singles, and not the general list's internal collection", async () => {
    renderPanel();

    await waitFor(() =>
      expect(outline()).toEqual([
        "Collections 1",
        "Posts",
        "Singles 1",
        "Homepage Single",
      ])
    );
    expect(fetchContentMenu).toHaveBeenCalled();
    expect(screen.queryByText("Form uploads")).not.toBeInTheDocument();
  });

  it("lists a collection the content menu does answer, so the one above is left out by the read", async () => {
    // The positive control: the same collection, answered by the read, is
    // drawn under its label, so its absence above is the read's doing.
    fetchContentMenu.mockResolvedValue(menu([POSTS, FORM_UPLOADS], [HOMEPAGE]));
    renderPanel();

    await waitFor(() =>
      expect(outline()).toEqual([
        "Collections 2",
        "Form uploads",
        "Posts",
        "Singles 1",
        "Homepage Single",
      ])
    );
  });
});

describe("the Content panel when the content-menu read fails", () => {
  it("says it couldn't load the content, and Try again asks for it again", async () => {
    fetchContentMenu.mockRejectedValue(new Error("offline"));
    renderPanel();

    // Not a blank panel: what went wrong, and a way to ask again.
    expect(
      await screen.findByText("Couldn't load your content")
    ).toBeInTheDocument();
    const asked = fetchContentMenu.mock.calls.length;
    fetchContentMenu.mockResolvedValue(menu([POSTS], [HOMEPAGE]));
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(outline()).toContain("Posts"));
    expect(fetchContentMenu.mock.calls.length).toBeGreaterThan(asked);
  });
});

describe("the command palette, from the same read", () => {
  it("offers the content menu's collections and Singles, and not the general list's internal collection", async () => {
    const { result } = renderHook(() => usePaletteResults(), { wrapper });

    await waitFor(() => expect(result.current.lists.complete).toBe(true));
    expect(result.current.collections.map(row => row.label)).toEqual(["Posts"]);
    expect(result.current.singles.map(row => row.label)).toEqual(["Homepage"]);
    expect(fetchContentMenu).toHaveBeenCalled();
  });
});
