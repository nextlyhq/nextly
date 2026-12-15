/**
 * The page's main region can be scrolled from the keyboard. It scrolls on its
 * own, so a page that holds nothing focusable (a page of facts, read-only)
 * would leave a keyboard user no way to scroll it: axe's
 * scrollable-region-focusable, WCAG 2.1.1. While it scrolls and holds nothing
 * focusable, it is a tab stop of its own; while it holds a control, or fits,
 * it adds no stop, and stays the skip link's target either way.
 *
 * jsdom lays nothing out, so whether the region scrolls is stated per case:
 * its content's height against its own.
 *
 * @module layout/__tests__/DashboardLayout.main-scroll-focus.test
 */
import { cleanup, render, screen, waitFor } from "@admin/__tests__/utils";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// The held banner asks the server; this suite is about the shell around it.
vi.mock("@admin/components/features/environments/HeldBanner", () => ({
  HeldBanner: () => null,
}));
// The environment mark reads the same answer, which these tests don't give.
vi.mock("@admin/components/features/environments/EnvironmentMark", () => ({
  EnvironmentMark: () => null,
  EnvironmentBarMark: () => null,
}));
vi.mock("@admin/components/layout/sidebar/DualSidebar", () => ({
  DualSidebar: () => <nav aria-label="Rail" />,
}));
vi.mock("@admin/components/layout/header", () => ({
  DashboardHeader: () => <header />,
}));
vi.mock("@admin/components/layout/sidebar", () => ({
  SidebarProvider: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@admin/context/providers/MediaProvider", () => ({
  MediaProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({}),
}));
vi.mock("@admin/components/shared/ThemeAwareLogo", () => ({
  ThemeAwareLogo: () => null,
}));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ pathname: "/admin/settings/environments" }),
}));

const { DashboardLayout } = await import("../DashboardLayout");

/** Whether the main region's content is taller than the region, per case. */
let scrolls = false;

beforeEach(() => {
  scrolls = false;
  // The main region's heights, as a browser would lay them out: content
  // taller than the region where the case says it scrolls.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.id === "nextly-main-content" && scrolls ? 2000 : 600;
    }
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => 600
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom draws nothing, so it can't say what CSS hides; a browser answers
// through `checkVisibility`. Here the `hidden` class is what hides.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
    configurable: true,
    value(this: HTMLElement) {
      return this.closest(".hidden") === null;
    },
  });
});

afterAll(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "checkVisibility");
});

const FACTS = (
  <dl>
    <dt>Environment</dt>
    <dd>Live</dd>
  </dl>
);

describe("the page's main region, from the keyboard", () => {
  it("is a tab stop while it scrolls and holds nothing focusable", () => {
    scrolls = true;
    render(<DashboardLayout>{FACTS}</DashboardLayout>);
    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "0");
  });

  it("shows where focus is while it is a stop, and draws nothing extra while it is not", () => {
    scrolls = true;
    const { rerender } = render(<DashboardLayout>{FACTS}</DashboardLayout>);
    // As a stop: the focus ring in the ring token, inside its own edge.
    expect(screen.getByRole("main")).toHaveClass(
      "focus-visible:ring-2",
      "focus-visible:ring-inset",
      "focus-visible:ring-ring"
    );

    rerender(
      <DashboardLayout>
        {FACTS}
        <button type="button">Save</button>
      </DashboardLayout>
    );
    return waitFor(() =>
      expect(screen.getByRole("main")).not.toHaveClass("focus-visible:ring-2")
    );
  });

  it("adds no stop while it scrolls with a control inside, which the keyboard reaches instead", () => {
    scrolls = true;
    render(
      <DashboardLayout>
        {FACTS}
        <button type="button">Save</button>
      </DashboardLayout>
    );
    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "-1");
  });

  it.each([
    [
      "taken out of the tab order",
      <button key="b" type="button" tabIndex={-1}>
        Close
      </button>,
    ],
    [
      "under an inert part of the page",
      <div key="d" inert>
        <button type="button">Close</button>
      </div>,
    ],
    [
      "in a disabled fieldset",
      <fieldset key="f" disabled>
        <input aria-label="Name" />
      </fieldset>,
    ],
    [
      "hidden by its styles, as a file input behind its own button is",
      <input key="i" type="file" aria-label="File" className="hidden" />,
    ],
  ])(
    "is still a tab stop while its only control is %s, which the keyboard can't reach",
    (_why, control) => {
      scrolls = true;
      render(
        <DashboardLayout>
          {FACTS}
          {control}
        </DashboardLayout>
      );
      expect(screen.getByRole("main")).toHaveAttribute("tabindex", "0");
    }
  );

  it("adds no stop while it fits, controls or none", () => {
    render(<DashboardLayout>{FACTS}</DashboardLayout>);
    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "-1");
  });

  it("follows the page: a stop once its only control goes, and none once one comes back", async () => {
    scrolls = true;
    const { rerender } = render(
      <DashboardLayout>
        {FACTS}
        <a href="/admin/settings">Settings</a>
      </DashboardLayout>
    );
    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "-1");

    rerender(<DashboardLayout>{FACTS}</DashboardLayout>);
    await waitFor(() =>
      expect(screen.getByRole("main")).toHaveAttribute("tabindex", "0")
    );

    rerender(
      <DashboardLayout>
        {FACTS}
        <button type="button">Release</button>
      </DashboardLayout>
    );
    await waitFor(() =>
      expect(screen.getByRole("main")).toHaveAttribute("tabindex", "-1")
    );
  });
});
