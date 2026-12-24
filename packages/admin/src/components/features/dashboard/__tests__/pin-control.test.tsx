/**
 * Each row of the Content navigation offers Pin or Unpin, named for the item
 * it pins ("Pin Posts", "Unpin Homepage") so a screen reader says which, and
 * shown on hover and on keyboard focus within the row, and always where
 * nothing can hover (a touch screen).
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

const lists = vi.hoisted(() => ({
  collections: [
    { id: "c1", name: "posts", label: "Posts" },
    { id: "c2", name: "pages", label: "Pages" },
  ] as Array<Record<string, unknown>>,
  singles: [{ id: "s1", slug: "homepage", label: "Homepage" }] as Array<
    Record<string, unknown>
  >,
  /** The slugs the person pinned. */
  pinned: ["pages", "homepage"] as string[],
}));

// The person's folds are their preferences: none differ from their default
// here, and a fold is sent and not waited on.
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: () =>
      Promise.resolve({
        contentFolds: [],
        contentLastList: null,
        editorPanel: "open",
      }),
    patch: () => new Promise<never>(() => {}),
  },
}));

vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useSidebarCollectionList: () => ({
    items: lists.collections,
    data: { items: lists.collections },
    isLoading: false,
    isComplete: true,
    error: null,
    isPinned: (slug: string) => lists.pinned.includes(slug),
    togglePin: () => {},
  }),
  useSidebarSingleList: () => ({
    items: lists.singles,
    isLoading: false,
    isComplete: true,
    isPinned: (slug: string) => lists.pinned.includes(slug),
    togglePin: () => {},
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", () => ({
  useSingles: () => ({ data: { items: [] } }),
  useEverySingle: () => ({ data: [] }),
}));
// What the admin's "open this document" rule reads for each Single's link:
// with no plugin's views published, every Single opens as its form.
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<object>()),
  useEveryNavCollection: () => ({ data: [] }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en" }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({}),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    capabilities: {
      collections: Object.fromEntries(
        lists.collections.map(c => [c.name, { canRead: true }])
      ),
      singles: Object.fromEntries(
        lists.singles.map(s => [s.slug, { canRead: true }])
      ),
    },
    canAccessCollection: () => true,
  }),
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
// The real row action, so its visibility is the component's own; the rest
// of the menu drawn plainly.
vi.mock("@admin/components/layout/sidebar", async importOriginal => ({
  ...(await importOriginal<object>()),
  SidebarMenu: ({ children }: { children: React.ReactNode }) => (
    <ul>{children}</ul>
  ),
  SidebarMenuItem: ({ children }: { children: React.ReactNode }) => (
    <li>{children}</li>
  ),
  SidebarMenuButton: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useSidebar: () => ({ state: "expanded", isMobile: false }),
}));

import { DynamicCollectionNav } from "../DynamicCollectionNav";
import { DynamicSingleNav } from "../DynamicSingleNav";

function renderNav(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <ul>
          <DynamicCollectionNav isActive={() => false} />
          <DynamicSingleNav isActive={() => false} />
        </ul>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

describe("the Content navigation's Pin control", () => {
  it("names the item it pins or unpins", () => {
    renderNav();
    expect(screen.getByRole("button", { name: "Pin Posts" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpin Pages" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpin Homepage" })).toBeTruthy();
  });

  it("shows an unpinned row's control on hover and on keyboard focus, and always where nothing can hover", () => {
    renderNav();
    const pin = screen.getByRole("button", { name: "Pin Posts" });
    // Hidden at rest on a desktop, shown on the row's hover and focus.
    expect(pin.className).toContain("md:opacity-0");
    expect(pin.className).toContain("group-hover/menu-item:opacity-100");
    expect(pin.className).toContain("group-focus-within/menu-item:opacity-100");
    // On a touch screen, which cannot hover, always shown.
    expect(pin.className).toContain("[@media(hover:none)]:opacity-100");
  });

  it("is a 24px target on every row, collection and Single, pinned or not", () => {
    renderNav();
    // The smallest a pointer target may be (WCAG 2.5.8): the menu action's
    // own 20px is replaced, not added beside.
    for (const name of ["Pin Posts", "Unpin Pages", "Unpin Homepage"]) {
      const control = screen.getByRole("button", { name });
      const classes = control.className.split(/\s+/);
      expect([name, classes.includes("w-6")]).toEqual([name, true]);
      expect([name, classes.includes("w-5")]).toEqual([name, false]);
    }
  });
});
