/**
 * The Content panel's Recent block: the person's items in the order the
 * server answered them, each by its title and never an id, each opening
 * where every other link to its document opens; and nothing at all when the
 * person has no items.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RecentItem } from "@admin/hooks/queries/useRecentItems";
import {
  rememberLayout,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

/** The address rule, as the test's: distinct from any hand-built link. */
const addressOf = vi.hoisted(() =>
  vi.fn(
    (document: { kind: string; slug: string; id?: string }) =>
      `/opens/${document.kind}/${document.slug}/${document.id ?? ""}`
  )
);
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress: () => addressOf,
}));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));
/** The page the admin is on, moved by a test as navigation moves it. */
const router = vi.hoisted(() => ({ pathname: "/admin/collections/posts" }));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ pathname: router.pathname }),
}));
/** What keeps the list Content opens next, watched for which links it keeps. */
const keepLastListOf = vi.hoisted(() => vi.fn());
vi.mock("@admin/hooks/queries/useMyPreferences", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useMyPreferences")
  >()),
  useKeepLastListOf: () => keepLastListOf,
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
}));

import { RecentItems as Drawn } from "../RecentItems";

let client: QueryClient;

/** The block as the panel draws it, inside the admin's query client. */
function RecentItems(props: React.ComponentProps<typeof Drawn>) {
  return (
    <QueryClientProvider client={client}>
      <Drawn {...props} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  client = new QueryClient();
  router.pathname = "/admin/collections/posts";
  api.post.mockReset();
  api.post.mockResolvedValue({ message: "Recorded.", recorded: true });
});

const AT = "2026-12-18T09:00:00.000Z";

const items: RecentItem[] = [
  {
    targetType: "entry",
    targetSlug: "posts",
    entryId: "e-3f9a",
    title: "Spring launch",
    openedAt: AT,
  },
  {
    targetType: "single",
    targetSlug: "homepage",
    entryId: "",
    title: "Homepage",
    openedAt: AT,
  },
  {
    targetType: "entry",
    targetSlug: "pages",
    entryId: "e-77c1",
    title: "About us",
    openedAt: AT,
  },
];

afterEach(() => {
  cleanup();
  addressOf.mockClear();
  keepLastListOf.mockClear();
  vi.restoreAllMocks();
});

describe("Recent in the Content panel", () => {
  it("lists the person's items by title, in the server's order, under Recent", () => {
    render(<RecentItems items={items} isActive={() => false} />);

    const recent = screen.getByRole("navigation", { name: "Recent" });
    expect(
      within(within(recent).getByRole("list"))
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["Spring launch", "Homepage", "About us"]);
    // A title, never an id.
    expect(recent.textContent).not.toContain("e-3f9a");
    expect(recent.textContent).not.toContain("e-77c1");
  });

  it("ends with Show all, which opens the Recently edited View", () => {
    render(<RecentItems items={items} isActive={() => false} />);

    const showAll = within(
      screen.getByRole("navigation", { name: "Recent" })
    ).getByRole("link", { name: "Show all recently edited" });
    expect(showAll).toHaveAttribute("href", "/admin/content/recent");
    expect(showAll).toHaveTextContent("Show all");
  });

  it("keeps Recently edited as the list Content opens next when Show all is followed, and never a recent document", () => {
    render(<RecentItems items={items} isActive={() => false} />);
    const recent = screen.getByRole("navigation", { name: "Recent" });

    fireEvent.click(
      within(recent).getByRole("link", { name: "Spring launch" })
    );
    expect(keepLastListOf).not.toHaveBeenCalled();

    fireEvent.click(
      within(recent).getByRole("link", { name: "Show all recently edited" })
    );
    expect(keepLastListOf).toHaveBeenCalledTimes(1);
    expect(keepLastListOf).toHaveBeenCalledWith("/admin/content/recent");
  });

  it("opens each item where every other link to it opens", () => {
    render(<RecentItems items={items} isActive={() => false} />);

    const links = within(
      within(screen.getByRole("navigation", { name: "Recent" })).getByRole(
        "list"
      )
    ).getAllByRole("link");
    expect(links.map(link => link.getAttribute("href"))).toEqual([
      "/opens/collection/posts/e-3f9a",
      "/opens/single/homepage/",
      "/opens/collection/pages/e-77c1",
    ]);
  });

  it("marks the item on screen as the current page", () => {
    render(
      <RecentItems
        items={items}
        isActive={href => href === "/opens/single/homepage/"}
      />
    );

    expect(screen.getByRole("link", { name: "Homepage" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(
      screen.getByRole("link", { name: "Spring launch" })
    ).not.toHaveAttribute("aria-current");
  });

  it("draws nothing when the person has no items", () => {
    const { container } = render(
      <RecentItems items={[]} isActive={() => false} />
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("navigation", { name: "Recent" })).toBeNull();
  });

  it("keeps the opened document's row from the first draw to its title", () => {
    const target = {
      targetType: "entry",
      targetSlug: "posts",
      entryId: "e-new",
    } as const;
    const one = items.slice(0, 1);
    const rowsIn = (recent: HTMLElement) =>
      Array.from(recent.querySelectorAll("li")).map(row => row.textContent);
    const { rerender } = render(
      <RecentItems
        items={one}
        opened={{ target, outcome: undefined }}
        isActive={() => false}
      />
    );
    const recent = screen.getByRole("navigation", { name: "Recent" });
    expect(rowsIn(recent)).toEqual(["", "Spring launch"]);
    // Neutral: no link and nothing read out for it. Show all still ends Recent.
    expect(
      within(recent)
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["Spring launch", "Show all"]);
    expect(within(recent).getByTestId("panel-ghost-row")).toHaveAttribute(
      "aria-hidden",
      "true"
    );

    rerender(
      <RecentItems
        items={one}
        opened={{ target, outcome: { title: "Autumn launch" } }}
        isActive={() => false}
      />
    );
    expect(rowsIn(recent)).toEqual(["Autumn launch", "Spring launch"]);
    expect(
      within(recent).getByRole("link", { name: "Autumn launch" })
    ).toHaveAttribute("href", "/opens/collection/posts/e-new");
  });

  it("keeps an empty place for a document that did not open, and says nothing of it", () => {
    const opened = {
      target: { targetType: "entry", targetSlug: "posts", entryId: "e-3f9a" },
      outcome: "not-opened",
    } as const;
    const { container, rerender } = render(
      <RecentItems
        items={items.slice(0, 2)}
        opened={opened}
        isActive={() => false}
      />
    );
    expect(container.textContent).not.toContain("Spring launch");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    // Show all still ends Recent; the place kept is no link.
    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([
      "Homepage",
      "Show all",
    ]);

    // Nothing else to list: the place is kept, and the heading is not seen.
    rerender(<RecentItems items={[]} opened={opened} isActive={() => false} />);
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(container.querySelector("nav")).toHaveClass("invisible");

    // The next page.
    rerender(<RecentItems items={[]} opened={null} isActive={() => false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("holds its room on the page it waited on until the person leaves it, not when they come back", () => {
    resetDeviceMemoryForTests();
    rememberLayout("recent-rows", 1);
    const block = (waiting: boolean) => (
      <RecentItems items={items} waiting={waiting} isActive={() => false} />
    );
    const rows = () => document.querySelectorAll("li").length;
    router.pathname = "/admin/collections/posts/a";
    const { rerender } = render(block(true));
    expect(rows()).toBe(1);
    // As many as there was room for, so nothing below moves on this page.
    rerender(block(false));
    expect(rows()).toBe(1);

    router.pathname = "/admin/collections/posts/b";
    rerender(block(false));
    expect(rows()).toBe(3);

    router.pathname = "/admin/collections/posts/a";
    rerender(block(false));
    expect(rows()).toBe(3);
  });

  it("shows every item on the next page, where this page had room for fewer", () => {
    resetDeviceMemoryForTests();
    rememberLayout("recent-rows", 1);
    const isActive = () => false;
    const { rerender } = render(
      <RecentItems items={[]} waiting isActive={isActive} />
    );
    const rows = () => document.querySelectorAll("li");
    rerender(<RecentItems items={items} isActive={isActive} />);
    // This page keeps the room it waited with, so nothing below it moves.
    expect(rows()).toHaveLength(1);

    // The person goes on, or loads the next page whole.
    router.pathname = "/admin/collections/pages";
    rerender(<RecentItems items={[]} waiting isActive={isActive} />);
    expect(rows()).toHaveLength(3);
    rerender(<RecentItems items={items} isActive={isActive} />);
    // Every item, and Show all after them.
    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([
      "Spring launch",
      "Homepage",
      "About us",
      "Show all",
    ]);
  });

  it("records the item a click opens, wherever it opens", () => {
    render(<RecentItems items={items} isActive={() => false} />);

    fireEvent.click(screen.getByRole("link", { name: "Homepage" }));

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/me/recent", {
      targetType: "single",
      targetSlug: "homepage",
    });
  });

  it("reads the person's items again when the admin moves to another page, not on its first draw", () => {
    const asked = vi.spyOn(client, "invalidateQueries");
    const { rerender } = render(
      <RecentItems items={items} isActive={() => false} />
    );
    expect(asked).not.toHaveBeenCalled();

    // A delete from the editor goes back to its list.
    router.pathname = "/admin/collections/posts/list";
    act(() => {
      rerender(<RecentItems items={items} isActive={() => false} />);
    });

    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith({ queryKey: ["me", "recent"] });
  });
});
