// @vitest-environment jsdom
/**
 * The page at `/admin/content`, `/admin/collections` and `/admin/singles`:
 * it sends the reader where a click on Content lands, in place of the address
 * asked at, or says there is no content they can open.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentLandingState } from "@admin/hooks/useContentLanding";
import { CHANGE_SETTINGS } from "@admin/lib/permissions/system-policy";

const state = vi.hoisted(() => ({
  landing: { status: "pending" } as ContentLandingState,
  permissions: [] as string[],
  search: {} as Record<string, string | string[] | undefined>,
  asked: [] as unknown[],
  showBuilder: true as boolean | undefined,
  permissionsAnswered: true,
  permissionsError: null as Error | null,
}));
const replaceTo = vi.hoisted(() => vi.fn());

vi.mock("@admin/hooks/useContentLanding", () => ({
  useContentLanding: (options: unknown) => {
    state.asked.push(options);
    return state.landing;
  },
}));
vi.mock("@admin/hooks/useSearchParams", () => ({
  useSearchParams: () => state.search,
  // The page is at one of its own addresses throughout; leaving them is
  // `content-landing-forward.test.tsx`'s question.
  useLocationPathname: () => "/admin/content",
}));
vi.mock("@admin/lib/navigation", () => ({
  replaceTo: (path: string) => replaceTo(path),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => state.permissions.includes(slug),
    hasAnswer: state.permissionsAnswered,
    error: state.permissionsError,
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ showBuilder: state.showBuilder }),
}));

import ContentLandingPage from "../index";

beforeEach(() => {
  replaceTo.mockClear();
  state.permissions = [];
  state.search = {};
  state.asked = [];
  state.showBuilder = true;
  state.permissionsAnswered = true;
  state.permissionsError = null;
});
afterEach(() => cleanup());

describe("Content's own address", () => {
  it("sends the reader where Content lands, in place of the address", () => {
    state.landing = {
      status: "settled",
      landing: { kind: "open", href: "/admin/collections/posts" },
    };
    render(<ContentLandingPage />);
    expect(replaceTo).toHaveBeenCalledWith("/admin/collections/posts");
    // On its way out it claims nothing: its one heading is the page's own,
    // read but not seen, never that there is nothing to open.
    expect(
      screen.getAllByRole("heading", { level: 1 }).map(h => h.textContent)
    ).toEqual(["Content"]);
  });

  it("claims nothing while the answers are on their way", () => {
    state.landing = { status: "pending" };
    render(<ContentLandingPage />);
    expect(replaceTo).not.toHaveBeenCalled();
    expect(screen.queryByText("No content you can open")).toBeNull();
  });

  it("has exactly one page heading in every state it draws", () => {
    // Fails against a state drawn with no heading (a blank box) or with a
    // hand-drawn one beside the shared page header.
    const headings = () =>
      screen.getAllByRole("heading", { level: 1 }).map(h => h.textContent);
    state.landing = { status: "pending" };
    render(<ContentLandingPage />);
    expect(headings()).toEqual(["Content"]);
    cleanup();
    state.landing = {
      status: "settled",
      landing: { kind: "nothing-to-open" },
    };
    state.permissionsAnswered = false;
    render(<ContentLandingPage />);
    expect(headings()).toEqual(["Content"]);
    cleanup();
    state.permissionsAnswered = true;
    render(<ContentLandingPage />);
    expect(headings()).toEqual(["No content you can open"]);
  });

  it("tells a screen reader it is loading while the page decides, by one status", () => {
    // Fails against a blank box hidden from assistive technology: a slow
    // answer would leave a screen-reader user hearing nothing.
    state.landing = { status: "pending" };
    render(<ContentLandingPage />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Loading content");
    cleanup();
    // Still deciding what to offer: there is nothing to open, and who may
    // build one is not known yet. The same status, not a second one.
    state.landing = {
      status: "settled",
      landing: { kind: "nothing-to-open" },
    };
    state.permissionsAnswered = false;
    render(<ContentLandingPage />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Loading content");
    cleanup();
    // Decided: the page says so itself, and the status is gone.
    state.permissionsAnswered = true;
    render(<ContentLandingPage />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says there is no content the reader can open, and sends them nowhere", () => {
    state.landing = {
      status: "settled",
      landing: { kind: "nothing-to-open" },
    };
    render(<ContentLandingPage />);
    expect(replaceTo).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { level: 1, name: "No content you can open" })
    ).toBeTruthy();
    expect(screen.getByText(/Ask an administrator for access/)).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /Create a collection/ })
    ).toBeNull();
  });

  it("asks the reader to choose where all they can open is in another menu, and claims no lack of access", () => {
    state.landing = { status: "settled", landing: { kind: "choose" } };
    render(<ContentLandingPage />);
    expect(replaceTo).not.toHaveBeenCalled();
    expect(
      screen.getAllByRole("heading", { level: 1 }).map(h => h.textContent)
    ).toEqual(["Content"]);
    expect(
      screen.getByText(/Choose a collection or Single from the Content menu/)
    ).toBeTruthy();
    expect(screen.queryByText("No content you can open")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("offers to build a collection to a reader who may change the schema", () => {
    state.landing = {
      status: "settled",
      landing: { kind: "nothing-to-open" },
    };
    // What a schema change asks, read from the policy rather than spelled here.
    state.permissions = [...CHANGE_SETTINGS];
    render(<ContentLandingPage />);
    expect(
      screen
        .getByRole("link", { name: /Create a collection/ })
        .getAttribute("href")
    ).toBe("/admin/builder/collections/new");
  });

  it("says nothing of access until the reader's permissions are known", () => {
    state.landing = {
      status: "settled",
      landing: { kind: "nothing-to-open" },
    };
    state.permissions = [...CHANGE_SETTINGS];
    // The permission list is a read of its own, after the content answer.
    // Fails against telling an administrator to ask an administrator.
    state.permissionsAnswered = false;
    render(<ContentLandingPage />);
    expect(screen.queryByText(/Ask an administrator/)).toBeNull();
    expect(screen.queryByText("No content you can open")).toBeNull();
    cleanup();
    // The read failed: there is still nothing to open, and nothing is
    // claimed of who may change that.
    state.permissionsError = new Error("offline");
    render(<ContentLandingPage />);
    expect(screen.getByText("No content you can open")).toBeTruthy();
    expect(screen.queryByText(/Ask an administrator/)).toBeNull();
    expect(
      screen.queryByRole("link", { name: /Create a collection/ })
    ).toBeNull();
  });

  it("offers no collection to build until the site says the builder is on", () => {
    state.landing = {
      status: "settled",
      landing: { kind: "nothing-to-open" },
    };
    state.permissions = [...CHANGE_SETTINGS];
    // Not answered yet, or the read failed: neither says the builder is on,
    // and the builder's own page would not open, so it is not offered.
    state.showBuilder = undefined;
    render(<ContentLandingPage />);
    expect(screen.getByText("No content you can open")).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /Create a collection/ })
    ).toBeNull();
    cleanup();
    // Turned off by the site: not offered either.
    state.showBuilder = false;
    render(<ContentLandingPage />);
    expect(
      screen.queryByRole("link", { name: /Create a collection/ })
    ).toBeNull();
  });

  it("says a failed read rather than that there is nothing", () => {
    state.landing = {
      status: "failed",
      failure: {
        title: "Couldn't load your content",
        description: "The admin couldn't load every collection and Single.",
        error: null,
        retry: () => {},
      },
    };
    render(<ContentLandingPage />);
    expect(screen.getByText("Couldn't load your content")).toBeTruthy();
    expect(screen.queryByText("No content you can open")).toBeNull();
    expect(replaceTo).not.toHaveBeenCalled();
  });

  it("passes on the Single a back link names, and no other value", () => {
    state.landing = { status: "pending" };
    state.search = { leaving: "homepage" };
    render(<ContentLandingPage />);
    expect(state.asked.at(-1)).toEqual({ leaving: "homepage" });
    cleanup();
    state.search = { leaving: "../posts" };
    render(<ContentLandingPage />);
    expect(state.asked.at(-1)).toEqual({ leaving: null });
  });
});
