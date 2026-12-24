// @vitest-environment jsdom
/**
 * ⌘K's "Recently visited": the person's last items lead the empty box, by
 * title with where each lives, in the server's order; typing leaves them
 * out; a pick opens the item where every other link to it opens and records
 * it again. Read from the menus' own hooks, as the other palette tests are.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecentItem } from "@admin/hooks/queries/useRecentItems";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useEveryListedCollection: () => ({
    items: [
      {
        name: "posts",
        label: "Posts",
        labels: { singular: "Post", plural: "Posts" },
      },
    ],
    isLoading: false,
    error: null,
    retry: vi.fn(),
  }),
  useSidebarSingleList: () => ({
    items: [{ slug: "homepage", label: "Homepage" }],
    isComplete: true,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuCollections: () => ({
    data: [],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => slug === "read-posts",
    canAccessCollection: () => false,
    capabilities: { canManageSettings: false },
    content: { isLoading: false, error: null, hasAnswer: true },
  }),
}));
// The address rule, as the test's: distinct from any hand-built link.
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress:
    () =>
    (document: { kind: string; slug: string; id?: string }): string =>
      `/opens/${document.kind}/${document.slug}/${document.id ?? ""}`,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ showBuilder: false }),
}));
const navigateTo = vi.fn();
vi.mock("@admin/lib/navigation", () => ({
  navigateTo: (path: string) => navigateTo(path),
}));

import { CommandPalette } from "./index";
import { setPaletteOpen } from "./palette-store";

const AT = "2026-12-18T09:00:00.000Z";

function entry(id: string, title: string): RecentItem {
  return {
    targetType: "entry",
    targetSlug: "posts",
    entryId: id,
    title,
    openedAt: AT,
  };
}

const RECENT: RecentItem[] = [
  entry("e5", "Fifth"),
  {
    targetType: "single",
    targetSlug: "homepage",
    entryId: "",
    title: "Homepage",
    openedAt: AT,
  },
  entry("e3", "Third"),
  entry("e2", "Second"),
  entry("e1", "First"),
];

function Bare({ children }: { children: ReactNode }): ReactElement {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function openPalette(): void {
  render(<CommandPalette />, { wrapper: Bare });
  act(() => setPaletteOpen(true));
}

/** The heading of each group drawn, in order. */
function headings(): string[] {
  return [...document.querySelectorAll("[cmdk-group-heading]")].map(
    heading => heading.textContent ?? ""
  );
}

/** The rows under one heading, as drawn. */
function rowsUnder(heading: string): string[] {
  const group = [...document.querySelectorAll("[cmdk-group]")].find(
    g => g.querySelector("[cmdk-group-heading]")?.textContent === heading
  );
  if (!(group instanceof HTMLElement)) return [];
  return within(group)
    .queryAllByRole("option")
    .map(option => option.textContent ?? "");
}

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  navigateTo.mockClear();
  api.get.mockResolvedValue({ items: RECENT });
  api.post.mockResolvedValue({ message: "Recorded.", recorded: true });
});

afterEach(() => {
  cleanup();
  act(() => setPaletteOpen(false));
});

describe("⌘K's Recently visited", () => {
  it("asks the server again each time it opens, whatever the admin's cache holds", async () => {
    // The admin's own defaults: an answer kept fresh for five minutes and
    // kept after the palette closes, so only a read made on opening brings
    // an item deleted or retitled since.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
    });
    render(<CommandPalette />, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    act(() => setPaletteOpen(true));
    await waitFor(() => expect(headings()[0]).toBe("Recently visited"));
    act(() => setPaletteOpen(false));
    api.get.mockResolvedValue({ items: [entry("e1", "First")] });

    act(() => setPaletteOpen(true));

    await waitFor(() =>
      expect(rowsUnder("Recently visited")).toEqual(["FirstPosts"])
    );
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("leads the empty box with the person's last five, in the server's order, each with where it lives", async () => {
    openPalette();

    await waitFor(() => expect(headings()[0]).toBe("Recently visited"));
    expect(api.get).toHaveBeenCalledWith("/me/recent");
    expect(rowsUnder("Recently visited")).toEqual([
      "FifthPosts",
      "HomepageSingle",
      "ThirdPosts",
      "SecondPosts",
      "FirstPosts",
    ]);
  });

  it("leaves them out once something is typed", async () => {
    openPalette();
    await waitFor(() => expect(headings()[0]).toBe("Recently visited"));

    fireEvent.change(screen.getByPlaceholderText("Search or jump to…"), {
      target: { value: "Fifth" },
    });

    expect(headings()).not.toContain("Recently visited");
  });

  it("draws no Recently visited when the person has none", async () => {
    api.get.mockResolvedValue({ items: [] });
    openPalette();

    await waitFor(() => expect(api.get).toHaveBeenCalled());
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    expect(headings()).not.toContain("Recently visited");
    // The rest of the empty box is as it was.
    expect(headings()).toContain("Collections");
  });

  it("opens a picked item where every other link to it opens, and records it again", async () => {
    openPalette();
    await waitFor(() => expect(headings()[0]).toBe("Recently visited"));

    fireEvent.click(screen.getByRole("option", { name: /^Third/ }));

    await waitFor(() =>
      expect(navigateTo).toHaveBeenCalledWith("/opens/collection/posts/e3")
    );
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/me/recent", {
        targetType: "entry",
        targetSlug: "posts",
        entryId: "e3",
      })
    );
  });

  it("records nothing when a row of another group is picked", async () => {
    openPalette();
    await waitFor(() => expect(headings()[0]).toBe("Recently visited"));

    fireEvent.click(screen.getByRole("option", { name: /^Posts/ }));

    await waitFor(() => expect(navigateTo).toHaveBeenCalled());
    expect(api.post).not.toHaveBeenCalled();
  });
});
