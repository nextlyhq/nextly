// @vitest-environment jsdom
/**
 * A plugin that chose the person's menu (`header.place: "menu"`) declares an
 * item there, never a component: a label, an icon, and a link or an action.
 * The menu draws the first two, under one divider after the theme row; the
 * rest go to the rail's Help menu, under a divider after the help links. Each
 * is drawn only while its menu is open, as a real menu item: reachable by the
 * keyboard, closing the menu when chosen, and Escape closes the menu around it.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render } from "@admin/__tests__/utils";
import { registerComponent } from "@admin/lib/plugins/component-registry";
import { navigateTo } from "@admin/lib/navigation";

import type { PluginUserMenuEntry } from "../../header/header-visibility";
import { RailHelp } from "../RailHelp";
import { UserProfileDropdown } from "../UserProfileDropdown";

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@admin/components/ui/toaster", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui/toaster")>()),
  toast,
}));
/** The runner the entry list's declared actions use, watched. */
const runner = vi.hoisted(() => ({
  runDeclaredAction: vi.fn(
    async (
      _action: unknown,
      _rows: readonly unknown[]
    ): Promise<{ ran: true } | { open: string }> => ({ ran: true })
  ),
}));
vi.mock(
  "@admin/components/features/entries/EntryList/declared-actions",
  () => runner
);

const SUPPORT: PluginUserMenuEntry = {
  plugin: "@acme/support",
  id: "acme-support.user-menu",
  label: "Support desk",
  icon: "LifeBuoy",
  to: "/admin/plugins/acme-support",
};
const STATUS: PluginUserMenuEntry = {
  plugin: "@acme/status",
  id: "acme-status.user-menu",
  label: "Status page",
  icon: "Activity",
  to: "https://status.example.com",
};
const SYNC: PluginUserMenuEntry = {
  plugin: "@acme/sync",
  id: "acme-sync.user-menu",
  label: "Sync now",
  icon: "RefreshCw",
  action: { run: { method: "POST", path: "/sync" } },
};
const REPORT: PluginUserMenuEntry = {
  plugin: "@acme/report",
  id: "acme-report.user-menu",
  label: "Report a problem",
  icon: "BookOpen",
  action: { open: "@acme/report/admin#ReportDialog" },
};

const BACKUP: PluginUserMenuEntry = {
  plugin: "@acme/backup",
  id: "acme-backup.user-menu",
  label: "Back up now",
  icon: "Archive",
  action: { run: { method: "POST", path: "/backup" } },
};

afterEach(() => {
  vi.mocked(navigateTo).mockReset();
  runner.runDeclaredAction.mockClear();
  toast.success.mockReset();
});

function renderMenu(pluginItems: PluginUserMenuEntry[]) {
  return render(
    <UserProfileDropdown
      user={{ id: "u1", name: "Ada" }}
      onLogout={() => {}}
      pluginItems={pluginItems}
    />
  );
}

function renderHelp(
  pluginItems: PluginUserMenuEntry[],
  hidden: ReadonlySet<
    "github" | "discord" | "docs" | "notifications"
  > = new Set()
) {
  return render(<RailHelp hidden={hidden} pluginItems={pluginItems} />);
}

const trigger = () => screen.getByRole("button", { name: "User profile menu" });
const helpTrigger = () => screen.getByRole("button", { name: "Help" });

/** The open menu's rows in order, by their accessible names. */
const itemNames = () =>
  Array.from(
    screen
      .getByRole("menu")
      .querySelectorAll<HTMLElement>('[role^="menuitem"]'),
    item => item.getAttribute("aria-label") ?? item.textContent
  );

describe("plugins' items in the person's menu", () => {
  it("draws one item, only while the menu is open, under a divider after the theme row", async () => {
    const user = userEvent.setup();
    renderMenu([SUPPORT]);
    expect(screen.queryByText("Support desk")).toBeNull();

    await user.click(trigger());
    expect(itemNames()).toEqual([
      "Account settings",
      "Light",
      "Dark",
      "System",
      "Support desk",
      "Sign out",
    ]);
    // One divider opens the plugins' rows, another stands before Sign out.
    const menu = screen.getByRole("menu");
    const [pluginsDivider] = within(menu).getAllByRole("separator");
    const theme = within(menu).getByRole("group", { name: "Theme" });
    const item = within(menu).getByRole("menuitem", { name: "Support desk" });
    expect(within(menu).getAllByRole("separator")).toHaveLength(2);
    expect(
      theme.compareDocumentPosition(pluginsDivider) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      pluginsDivider.compareDocumentPosition(item) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByText("Support desk")).toBeNull();
  });

  it("draws two items, in the order handed, and none in Help", async () => {
    const user = userEvent.setup();
    renderMenu([SYNC, SUPPORT]);
    await user.click(trigger());
    expect(itemNames().slice(4, 6)).toEqual(["Sync now", "Support desk"]);
  });

  it("draws only the first two of three; the third goes to Help, under a divider after the help links", async () => {
    const user = userEvent.setup();
    renderMenu([SYNC, SUPPORT, BACKUP]);
    await user.click(trigger());
    expect(itemNames()).toEqual([
      "Account settings",
      "Light",
      "Dark",
      "System",
      "Sync now",
      "Support desk",
      "Sign out",
    ]);
    await user.keyboard("{Escape}");

    renderHelp([SYNC, SUPPORT, BACKUP]);
    await user.click(helpTrigger());
    expect(itemNames()).toEqual([
      "Documentation",
      "GitHub",
      "Discord",
      "Back up now",
    ]);
    const menu = screen.getByRole("menu");
    const [divider] = within(menu).getAllByRole("separator");
    expect(
      within(menu)
        .getByRole("menuitem", { name: /Discord/ })
        .compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      divider.compareDocumentPosition(
        within(menu).getByRole("menuitem", { name: "Back up now" })
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("puts no plugin row, and no divider for one, in Help while two or fewer are placed", async () => {
    const user = userEvent.setup();
    renderHelp([SYNC, SUPPORT]);
    await user.click(helpTrigger());
    expect(itemNames()).toEqual(["Documentation", "GitHub", "Discord"]);
    expect(
      within(screen.getByRole("menu")).queryAllByRole("separator")
    ).toEqual([]);
  });

  it("keeps Help, with the moved item, when a plugin hides every help link", async () => {
    const user = userEvent.setup();
    renderHelp([SYNC, SUPPORT, BACKUP], new Set(["docs", "github", "discord"]));
    await user.click(helpTrigger());
    expect(itemNames()).toEqual(["Back up now"]);
  });

  it("reaches an item from the keyboard, and Enter on a link navigates in place and closes the menu", async () => {
    const user = userEvent.setup();
    renderMenu([SUPPORT]);
    trigger().focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: "Support desk" });
    while (document.activeElement !== item) await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(navigateTo).toHaveBeenCalledWith("/admin/plugins/acme-support");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens an absolute URL in a new tab", async () => {
    const user = userEvent.setup();
    renderMenu([STATUS]);
    await user.click(trigger());
    const link = screen.getByRole("menuitem", { name: /Status page/ });
    expect(link.getAttribute("href")).toBe("https://status.example.com");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link).toHaveAccessibleDescription("Opens in a new tab");
  });

  it("describes no admin path as leaving the admin", async () => {
    const user = userEvent.setup();
    renderMenu([SUPPORT]);
    await user.click(trigger());
    const link = screen.getByRole("menuitem", { name: "Support desk" });
    expect(link.getAttribute("target")).toBeNull();
    expect(link).not.toHaveAccessibleDescription();
  });

  it("runs an action through the declared-action runner on no rows, and closes the menu", async () => {
    const user = userEvent.setup();
    renderMenu([SYNC]);
    await user.click(trigger());
    await user.click(screen.getByRole("menuitem", { name: "Sync now" }));

    expect(runner.runDeclaredAction).toHaveBeenCalledWith(
      {
        plugin: "@acme/sync",
        id: "acme-sync.user-menu",
        action: SYNC.action,
      },
      []
    );
    expect(screen.queryByRole("menu")).toBeNull();
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Sync now: done.")
    );
  });

  it("runs a moved action from Help through the same runner", async () => {
    const user = userEvent.setup();
    renderHelp([SYNC, SUPPORT, BACKUP]);
    await user.click(helpTrigger());
    await user.click(screen.getByRole("menuitem", { name: "Back up now" }));
    expect(runner.runDeclaredAction).toHaveBeenCalledWith(
      {
        plugin: "@acme/backup",
        id: "acme-backup.user-menu",
        action: BACKUP.action,
      },
      []
    );
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("draws the component an action opens in a dialog, outside the closed menu", async () => {
    registerComponent("@acme/report/admin#ReportDialog", () => (
      <p>Tell us what went wrong</p>
    ));
    runner.runDeclaredAction.mockResolvedValueOnce({
      open: "@acme/report/admin#ReportDialog",
    });
    const user = userEvent.setup();
    renderMenu([REPORT]);
    await user.click(trigger());
    await user.click(
      screen.getByRole("menuitem", { name: "Report a problem" })
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Report a problem")).toBeTruthy();
    expect(within(dialog).getByText("Tell us what went wrong")).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
