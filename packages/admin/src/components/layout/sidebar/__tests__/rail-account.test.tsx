// @vitest-environment jsdom
/**
 * The rail's foot holds the reader's Inbox, the Help item and their account
 * menu, which used to sit at the right end of the top bar, in that order, so
 * Help stands directly above the avatar.
 *
 * A plugin's header powers carry over: `header.hide` and `hideDefaults` hide
 * the same items in their new places (the Inbox here, the help links in
 * Help). A plugin's own header item stays in the top bar. The Inbox is
 * offered whether or not the builder runs. Nothing here is drawn until the
 * workspace answer deciding it is in, so the foot never changes after its
 * first paint; nothing in it waits on the reader's permissions.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";

let mockBranding: AdminBranding | undefined;
let mockWorkspacePending = false;
let mockPermissionsLoading = false;
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => mockBranding,
  useBrandingStatus: () => ({
    isPending: mockWorkspacePending,
    isUnavailable: false,
    isBrandingUnavailable: false,
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({ isLoading: mockPermissionsLoading }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: null }),
}));
vi.mock("@admin/hooks/useLogout", () => ({
  useLogout: () => () => {},
}));
vi.mock("@admin/components/features/notifications", () => ({
  InboxButton: ({ side, align }: { side?: string; align?: string }) => (
    <button
      type="button"
      data-testid="inbox"
      data-side={side}
      data-align={align}
      aria-label="Inbox"
    />
  ),
}));
/** Help as RailAccount hands it its props, read back by the tests. */
vi.mock("../RailHelp", () => ({
  RailHelp: ({
    hidden,
    pluginItems,
    side,
    align,
  }: {
    hidden: ReadonlySet<string>;
    pluginItems: readonly { label: string }[];
    side?: string;
    align?: string;
  }) => (
    <button
      type="button"
      data-testid="help"
      aria-label="Help"
      data-hidden={[...hidden].sort().join(",")}
      data-items={pluginItems.map(item => item.label).join(",")}
      data-side={side}
      data-align={align}
    />
  ),
}));
/** The menu as RailAccount hands it its props, read back by the tests. */
vi.mock("../UserProfileDropdown", () => ({
  UserProfileDropdown: ({
    pluginItems,
    side,
    align,
  }: {
    pluginItems: readonly { label: string }[];
    side?: string;
    align?: string;
  }) => (
    <div
      data-testid="account-menu"
      data-items={pluginItems.map(item => item.label).join(",")}
      data-side={side}
      data-align={align}
    />
  ),
}));

import { RailAccount } from "../RailAccount";

const marker = () =>
  screen.getByTestId("rail-account").getAttribute("data-shell-answers");

afterEach(() => {
  mockBranding = undefined;
  mockWorkspacePending = false;
  mockPermissionsLoading = false;
});

describe("the rail's account foot", () => {
  it("offers the Inbox and the menu, both opening to the right of the rail", () => {
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    expect(screen.getByTestId("inbox")).toHaveAttribute("data-side", "right");
    expect(screen.getByTestId("account-menu")).toHaveAttribute(
      "data-side",
      "right"
    );
    expect(screen.getByTestId("help")).toHaveAttribute("data-side", "right");
  });

  it("stands the Inbox, then Help, then the avatar, so Help is directly above the avatar", () => {
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    const foot = screen.getByTestId("rail-account");
    const order = Array.from(foot.querySelectorAll("[data-testid]"), node =>
      node.getAttribute("data-testid")
    ).filter(id => ["inbox", "help", "account-menu"].includes(id ?? ""));
    expect(order).toEqual(["inbox", "help", "account-menu"]);
  });

  it("hands Help and the menu every plugin's menu item, in plugin order", () => {
    const menuItem = (name: string, label: string) => ({
      name,
      collections: [],
      header: {
        place: "menu",
        item: { id: `${name}.user-menu`, label, icon: "Puzzle", to: "/x" },
      },
    });
    mockBranding = {
      plugins: [
        menuItem("@acme/a", "One"),
        menuItem("@acme/b", "Two"),
        menuItem("@acme/c", "Three"),
      ],
    } as AdminBranding;
    render(<RailAccount />);
    expect(screen.getByTestId("help")).toHaveAttribute(
      "data-items",
      "One,Two,Three"
    );
    expect(screen.getByTestId("account-menu")).toHaveAttribute(
      "data-items",
      "One,Two,Three"
    );
  });

  it("hides what a plugin's header.hide lists, in their new places", () => {
    mockBranding = {
      plugins: [
        {
          name: "@acme/p",
          collections: [],
          header: { hide: ["github", "notifications"] },
        },
      ],
    } as AdminBranding;
    render(<RailAccount />);
    expect(screen.queryByTestId("inbox")).not.toBeInTheDocument();
    expect(screen.getByTestId("help")).toHaveAttribute(
      "data-hidden",
      "github,notifications"
    );
  });

  it("hides every default where a plugin asks hideDefaults", () => {
    mockBranding = {
      plugins: [
        { name: "@acme/p", collections: [], header: { hideDefaults: true } },
      ],
    } as AdminBranding;
    render(<RailAccount />);
    expect(screen.queryByTestId("inbox")).not.toBeInTheDocument();
    expect(screen.getByTestId("help")).toHaveAttribute(
      "data-hidden",
      "discord,docs,github,notifications"
    );
  });

  it("offers the Inbox whether or not the builder runs", () => {
    // The schema-change journal it once showed has left it, so nothing about
    // it depends on the builder any more.
    mockBranding = { plugins: [], showBuilder: false } as AdminBranding;
    const { unmount } = render(<RailAccount />);
    expect(screen.getByTestId("inbox")).toBeInTheDocument();
    unmount();
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    expect(screen.getByTestId("inbox")).toBeInTheDocument();
  });
});

describe("the account controls in the phone's drawer", () => {
  // That the open menus stay inside a phone's window is measured in a browser
  // (`e2e/tests/user-menu.spec.ts`); this holds what puts them there.
  it("stack as the rail's foot does, and open above, centred on their button", () => {
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount placement="drawer" />);
    expect(screen.getByTestId("rail-account").className).toContain("flex-col");
    for (const control of ["inbox", "help", "account-menu"]) {
      expect(screen.getByTestId(control)).toHaveAttribute("data-side", "top");
      expect(screen.getByTestId(control)).toHaveAttribute(
        "data-align",
        "center"
      );
    }
  });
});

describe("the account controls drawn in the top bar", () => {
  afterEach(() => {
    document.querySelectorAll("nextjs-portal").forEach(node => node.remove());
  });

  it("sit in a row, open downwards and keep no development space", () => {
    document.body.append(document.createElement("nextjs-portal"));
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount placement="bar" />);
    const foot = screen.getByTestId("bar-account");
    expect(foot.className).not.toContain("flex-col");
    expect(foot.className).not.toContain("pb-16");
    expect(screen.getByTestId("inbox")).toHaveAttribute("data-side", "bottom");
    expect(screen.getByTestId("account-menu")).toHaveAttribute(
      "data-side",
      "bottom"
    );
  });
});

describe("the rail's account foot while its answers arrive", () => {
  it("draws nothing visible, and says so, while the workspace answer is pending", () => {
    mockWorkspacePending = true;
    render(<RailAccount />);
    expect(screen.getByTestId("account-menu")).not.toBeVisible();
    expect(screen.getByTestId("inbox")).not.toBeVisible();
    expect(marker()).toBe("pending");
  });

  it("draws the Inbox, Help and the menu without waiting on the reader's permissions", () => {
    // Nothing at the foot reads them: the Inbox counts the reader's own
    // notices, and Help and the menu are every reader's.
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    mockPermissionsLoading = true;
    render(<RailAccount />);
    expect(screen.getByTestId("inbox")).toBeVisible();
    expect(screen.getByTestId("help")).toBeVisible();
    expect(screen.getByTestId("account-menu")).toBeVisible();
    expect(marker()).toBe("settled");
  });

  it("draws the Inbox and the menu once the workspace answer is in", () => {
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    expect(screen.getByTestId("inbox")).toBeVisible();
    expect(screen.getByTestId("account-menu")).toBeVisible();
    expect(marker()).toBe("settled");
  });
});

describe("the rail's account foot and Next.js's development badge", () => {
  afterEach(() => {
    document.querySelectorAll("nextjs-portal").forEach(node => node.remove());
  });

  it("keeps no space below the avatar where Next.js draws no overlay", () => {
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    expect(screen.getByTestId("rail-account").className).not.toContain("pb-16");
  });

  it("keeps its foot clear once Next.js's development overlay is in the page", async () => {
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    // Next.js adds its overlay after the page has started, as `next dev` does.
    await act(async () => {
      document.body.append(document.createElement("nextjs-portal"));
    });
    expect(screen.getByTestId("rail-account").className).toContain("pb-16");
  });

  it("keeps its foot clear where the overlay was there first", () => {
    document.body.append(document.createElement("nextjs-portal"));
    mockBranding = { plugins: [], showBuilder: true } as AdminBranding;
    render(<RailAccount />);
    expect(screen.getByTestId("rail-account").className).toContain("pb-16");
  });
});
