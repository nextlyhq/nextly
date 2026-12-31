// @vitest-environment jsdom
/**
 * The tabs above the Components list, on a site with two headers, two footers
 * and three components used anywhere: All, Headers, Footers and Other, each
 * with its count, read by the tab's own filter; the open tab is the one the
 * list's address filters by, and a tab leads to the list filtered by it.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigateTo = vi.hoisted(() => vi.fn<(href: string) => void>());
vi.mock("@nextlyhq/plugin-sdk/admin", async () => {
  const ui = await import("@nextlyhq/ui");
  return { navigateTo, PageTabs: ui.PageTabs, PageTab: ui.PageTab };
});

const { ComponentUseAsTabs } = await import("./ComponentUseAsTabs");
const { componentTabWhere } = await import("./use-as-tabs");

/** The site's components, by "Use as": two headers, two footers, three others. */
const SITE = ["header", "header", "footer", "footer", "", null, null] as const;

/** How many of the site's components a `where` matches, as the server would. */
function matching(where: unknown): number {
  const json = JSON.stringify(where ?? null);
  if (json === JSON.stringify(null)) return SITE.length;
  if (json === JSON.stringify(componentTabWhere("headers"))) {
    return SITE.filter(area => area === "header").length;
  }
  if (json === JSON.stringify(componentTabWhere("footers"))) {
    return SITE.filter(area => area === "footer").length;
  }
  if (json === JSON.stringify(componentTabWhere("other"))) {
    return SITE.filter(area => area !== "header" && area !== "footer").length;
  }
  throw new Error(`unexpected where ${json}`);
}

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), "http://localhost");
  const where = url.searchParams.get("where");
  return new Response(
    JSON.stringify({
      total: matching(where === null ? null : JSON.parse(where)),
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
});

function at(search: string): void {
  window.history.replaceState(
    null,
    "",
    `/admin/collections/components${search}`
  );
}

function renderTabs(): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ComponentUseAsTabs context={{ collection: "components" }} />, {
    wrapper,
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  navigateTo.mockReset();
  at("");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  at("");
});

describe("the Components list's tabs", () => {
  it("are All, Headers, Footers and Other, each with its count", async () => {
    renderTabs();
    const nav = screen.getByRole("navigation", { name: "Components by use" });
    expect(nav).toBeTruthy();
    for (const name of ["All, 7", "Headers, 2", "Footers, 2", "Other, 3"]) {
      expect(await screen.findByRole("link", { name })).toBeTruthy();
    }
    // Drafts are counted, as the list shows them.
    for (const [input] of fetchMock.mock.calls) {
      const url = new URL(String(input), "http://localhost");
      expect(url.pathname).toBe(
        "/admin/api/collections/components/entries/count"
      );
      expect(url.searchParams.get("status")).toBe("all");
    }
  });

  it("marks All open on the unfiltered list, and the tab the address filters by", async () => {
    renderTabs();
    expect(
      (await screen.findByRole("link", { name: "All, 7" })).getAttribute(
        "aria-current"
      )
    ).toBe("page");
    cleanup();
    at(
      `?where=${encodeURIComponent(JSON.stringify(componentTabWhere("footers")))}`
    );
    renderTabs();
    expect(
      (await screen.findByRole("link", { name: "Footers, 2" })).getAttribute(
        "aria-current"
      )
    ).toBe("page");
    expect(
      screen.getByRole("link", { name: "All, 7" }).getAttribute("aria-current")
    ).toBeNull();
  });

  it("leads to the list filtered by the tab, and follows the address as it moves", async () => {
    const user = userEvent.setup();
    renderTabs();
    await user.click(await screen.findByRole("link", { name: "Headers, 2" }));
    const href = navigateTo.mock.calls.at(-1)?.[0] ?? "";
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/admin/collections/components");
    expect(JSON.parse(url.searchParams.get("where") ?? "null")).toEqual(
      componentTabWhere("headers")
    );
    // The admin moves the address and says so; the open tab follows.
    act(() => {
      at(url.search);
      window.dispatchEvent(new Event("locationchange"));
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("link", { name: "Headers, 2" })
          .getAttribute("aria-current")
      ).toBe("page")
    );
  });

  it("leads back to the unfiltered list from a tab, dropping only the where", async () => {
    const user = userEvent.setup();
    at(
      `?sort=title&where=${encodeURIComponent(JSON.stringify(componentTabWhere("headers")))}`
    );
    renderTabs();
    await user.click(await screen.findByRole("link", { name: "All, 7" }));
    // The SDK's navigation moves on a changed query alone, so the list
    // reads the address without its filter.
    expect(navigateTo).toHaveBeenLastCalledWith(
      "/admin/collections/components?sort=title"
    );
  });

  it("draws the tabs without numbers while the counts can't be read", async () => {
    fetchMock.mockImplementation(
      async () => new Response("{}", { status: 500 })
    );
    renderTabs();
    expect(await screen.findByRole("link", { name: "Headers" })).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: /Headers, / })).toBeNull();
  });
});
