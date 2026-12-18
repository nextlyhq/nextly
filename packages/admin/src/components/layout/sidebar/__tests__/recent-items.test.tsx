/**
 * The Content panel's Recent block: the person's items in the order the
 * server answered them, each by its title and never an id, each opening
 * where every other link to its document opens; and nothing at all when the
 * person has no items.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RecentItem } from "@admin/hooks/queries/useRecentItems";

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

import { RecentItems } from "../RecentItems";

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
});

describe("Recent in the Content panel", () => {
  it("lists the person's items by title, in the server's order, under Recent", () => {
    render(<RecentItems items={items} isActive={() => false} />);

    const recent = screen.getByRole("navigation", { name: "Recent" });
    expect(
      within(recent)
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["Spring launch", "Homepage", "About us"]);
    // A title, never an id.
    expect(recent.textContent).not.toContain("e-3f9a");
    expect(recent.textContent).not.toContain("e-77c1");
  });

  it("opens each item where every other link to it opens", () => {
    render(<RecentItems items={items} isActive={() => false} />);

    const links = within(
      screen.getByRole("navigation", { name: "Recent" })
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
});
