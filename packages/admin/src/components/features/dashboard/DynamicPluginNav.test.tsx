/**
 * The plugins panel must offer a route to the overview on every install,
 * including one with nothing installed, and lists only its own links: never a
 * plugin's collections or menu items, which are drawn where the plugin puts
 * them.
 *
 * The empty-install case matters most on mobile, where the primary plugins
 * icon only opens this panel rather than navigating, so a panel with no link
 * leaves `/admin/plugins` unreachable from anywhere in the UI.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";

let mockBranding: AdminBranding | undefined;

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => mockBranding,
}));
let mockCanManageSettings = true;
/** Which permission slugs the reader holds. */
let mockHolds: (slug: string) => boolean = () => true;
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => mockHolds(slug),
    capabilities: {
      canViewCollections: true,
      canManageSettings: mockCanManageSettings,
      isSuperAdmin: false,
      collections: {},
    },
  }),
}));
import { DynamicPluginNav } from "@admin/components/features/dashboard/DynamicPluginNav";
import { SidebarProvider } from "@admin/components/layout/sidebar";
import { useSidebarNavigation } from "@admin/hooks/useSidebarNavigation";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";

const noop = () => false;

/**
 * Renders the panel with the REAL `isActive`, for the one pathname given.
 *
 * The sidebar's matcher rather than one written here: a copy would agree on
 * the day it was written and then answer for itself, and what is under test is
 * how the overview composes with that matcher, not whether the composition can
 * be restated.
 *
 * Empty navigation items because `isActive` reads only the pathname; the items
 * feed accordion state, which nothing here asserts on.
 */
function ActiveStateHarness({ pathname }: { pathname: string }) {
  const { isActive } = useSidebarNavigation([], pathname);
  return <DynamicPluginNav isActive={isActive} />;
}

function renderAt(pathname: string) {
  return render(
    <SidebarProvider defaultOpen>
      <ActiveStateHarness pathname={pathname} />
    </SidebarProvider>
  );
}

// The real provider rather than a mocked `useSidebar`: the component reads
// collapsed state from it, so a stub would let a change to that contract pass
// unnoticed here.
function renderNav({ collapsed = false }: { collapsed?: boolean } = {}) {
  return render(
    <SidebarProvider defaultOpen={!collapsed}>
      <DynamicPluginNav isActive={noop} />
    </SidebarProvider>
  );
}

afterEach(() => {
  mockHolds = () => true;
  mockBranding = undefined;
  mockCanManageSettings = true;
  vi.restoreAllMocks();
});

describe("DynamicPluginNav", () => {
  it("offers the overview link when nothing is installed", () => {
    mockBranding = { plugins: [] } as unknown as AdminBranding;

    renderNav();

    const link = screen.getByRole("link", { name: /installed plugins/i });
    expect(link).toHaveAttribute("href", "/admin/plugins");
  });

  /**
   * The separating case: what distinguishes "renders the link always" from
   * "renders it for users who can open the page" is the capability.
   */
  it("withholds the link from a reader who cannot open the page", () => {
    // The panel must still RENDER for this reader, so it holds a plugin's
    // own settings permission. Without it the component returns early and
    // the assertion below is satisfied by that return rather than by the gate
    // under test.
    mockCanManageSettings = false;
    mockHolds = slug => slug === "manage-acme";
    mockBranding = {
      plugins: [
        {
          name: "@acme/p",
          collections: [],
          settings: { component: "@acme/p/admin#S", permission: "manage-acme" },
        },
      ],
    } as unknown as AdminBranding;

    const { container } = renderNav();

    expect(container).not.toBeEmptyDOMElement();
    expect(
      screen.queryByRole("link", { name: /installed plugins/i })
    ).toBeNull();
  });

  it("still offers exactly one overview link when plugins are installed", () => {
    mockBranding = {
      plugins: [{ name: "@acme/p", collections: [] }],
    } as unknown as AdminBranding;

    renderNav();

    // Exactly one. This component owns the overview link; a second copy
    // rendered by the panel around it would put two adjacent links to the same
    // page in front of every non-empty install.
    expect(
      screen.getAllByRole("link", { name: /installed plugins/i })
    ).toHaveLength(1);
  });
});

/**
 * Which sidebar entry the overview claims.
 *
 * A plugin's own pages are descendants of `/admin/plugins`, so an exact match
 * would leave the secondary navigation with nothing selected while reading a
 * plugin's detail page. The directory is the case pulling the other way, and
 * it is answered by living under a different prefix rather than by a rule
 * here — which is what the last case pins.
 */
describe("DynamicPluginNav overview active state", () => {
  function overviewActive() {
    return screen
      .getByRole("link", { name: /installed plugins/i })
      .getAttribute("data-active");
  }

  it.each([
    ["/admin/plugins", "true"],
    ["/admin/plugins/acme-forms", "true"],
    ["/admin/plugins/acme-forms/settings", "true"],
    // A plugin that happens to be called "browse" is still a plugin, and its
    // page belongs to this entry like any other.
    ["/admin/plugins/browse", "true"],
    // The directory, which Browse owns. It is outside the prefix, so this is
    // false without the overview having to exclude anything.
    ["/admin/plugin-directory", "false"],
  ])("at %s the overview is active=%s", (pathname, expected) => {
    mockBranding = { plugins: [] } as unknown as AdminBranding;

    renderAt(pathname);

    expect(overviewActive()).toBe(expected);
  });
});

describe("DynamicPluginNav lists nothing a plugin contributes", () => {
  /** Plugins with collections and menu items, placed every way there is. */
  function givePluginsWithItemsAndCollections() {
    mockBranding = {
      plugins: [
        {
          name: "@acme/old",
          placement: "plugins",
          collections: ["widgets"],
          menu: [{ label: "Old report", to: "/admin/plugins/acme-old/r" }],
        },
        {
          name: "@acme/nowhere",
          placement: "none",
          collections: ["gadgets"],
          menu: [
            { label: "Hidden report", to: "/admin/plugins/acme-nowhere/r" },
          ],
        },
        {
          name: "@acme/plain",
          collections: ["gizmos"],
          menu: [{ label: "Plain report", to: "/admin/plugins/acme-plain/r" }],
        },
      ],
    } as unknown as AdminBranding;
  }

  it("draws only the overview, whatever the plugins contribute", () => {
    givePluginsWithItemsAndCollections();

    renderNav();

    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([
      "Installed Plugins",
    ]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("draws nothing for a reader who may open a plugin's items but not the overview", () => {
    givePluginsWithItemsAndCollections();
    mockCanManageSettings = false;

    const { container } = renderNav();

    expect(container.querySelector("li")).toBeNull();
  });

  it("lists only the overview in the collapsed menu", async () => {
    givePluginsWithItemsAndCollections();

    const { container } = renderNav({ collapsed: true });
    fireEvent.mouseEnter(container.querySelector("li")!);

    expect(
      await screen.findByRole("menuitem", { name: /installed plugins/i })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  });
});

/**
 * A role holding only a plugin's own settings permission can open that
 * plugin's settings page, whose gate asks that permission, but not the
 * overview or the plugin's detail page, which ask `manage-settings`. The
 * panel is its only route to the page.
 */
describe("DynamicPluginNav for a plugin's own settings role", () => {
  const SETTINGS_PERMISSION = "manage-acme-seo-settings";
  const settingsHref = `/admin/plugins/${pluginSlug("@acme/seo")}/settings`;

  function givePluginWithOwnSettingsPermission(
    overrides: Record<string, unknown> = {}
  ) {
    mockCanManageSettings = false;
    mockBranding = {
      plugins: [
        {
          name: "@acme/seo",
          appearance: { label: "SEO" },
          settings: {
            component: "@acme/seo/admin#Settings",
            permission: SETTINGS_PERMISSION,
          },
          ...overrides,
        },
      ],
    } as unknown as AdminBranding;
  }

  it("links a role holding only that permission to the plugin's settings", () => {
    givePluginWithOwnSettingsPermission();
    mockHolds = slug => slug === SETTINGS_PERMISSION;

    renderNav();

    expect(screen.getByRole("link", { name: "SEO settings" })).toHaveAttribute(
      "href",
      settingsHref
    );
    // Still not the overview, which that role cannot open.
    expect(
      screen.queryByRole("link", { name: /installed plugins/i })
    ).toBeNull();
  });

  it("offers nothing to a role holding neither that permission nor manage-settings", () => {
    givePluginWithOwnSettingsPermission();
    mockHolds = () => false;

    const { container } = renderNav();

    expect(screen.queryByRole("link", { name: /settings/i })).toBeNull();
    expect(container.querySelector("li")).toBeNull();
  });

  it("leaves a settings manager on the overview, which leads to every plugin's settings", () => {
    givePluginWithOwnSettingsPermission();
    mockCanManageSettings = true;

    renderNav();

    expect(
      screen.getByRole("link", { name: /installed plugins/i })
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "SEO settings" })).toBeNull();
  });

  it("offers no link to a disabled plugin's settings, which do not load", () => {
    givePluginWithOwnSettingsPermission({ enabled: false });
    mockHolds = slug => slug === SETTINGS_PERMISSION;

    renderNav();

    expect(screen.queryByRole("link", { name: "SEO settings" })).toBeNull();
  });

  it("finds the link by the plugin's name in the panel's search", () => {
    givePluginWithOwnSettingsPermission();
    mockHolds = slug => slug === SETTINGS_PERMISSION;

    const { rerender } = render(
      <SidebarProvider defaultOpen>
        <DynamicPluginNav isActive={noop} search="seo" />
      </SidebarProvider>
    );
    expect(screen.getByRole("link", { name: "SEO settings" })).toBeDefined();

    rerender(
      <SidebarProvider defaultOpen>
        <DynamicPluginNav isActive={noop} search="forms" />
      </SidebarProvider>
    );
    expect(screen.queryByRole("link", { name: "SEO settings" })).toBeNull();
  });

  it("marks the link active on the settings page", () => {
    givePluginWithOwnSettingsPermission();
    mockHolds = slug => slug === SETTINGS_PERMISSION;

    renderAt(settingsHref);

    expect(screen.getByRole("link", { name: "SEO settings" })).toHaveAttribute(
      "data-active",
      "true"
    );
  });

  it("lists the link in the collapsed menu", async () => {
    givePluginWithOwnSettingsPermission();
    mockHolds = slug => slug === SETTINGS_PERMISSION;

    const { container } = renderNav({ collapsed: true });
    fireEvent.mouseEnter(container.querySelector("li")!);

    const item = await screen.findByRole("menuitem", { name: "SEO settings" });
    expect(item).toHaveAttribute("href", settingsHref);
  });
});
