/**
 * The Plugins panel lists no plugin's items: the Page Builder, with its own
 * rail item, has its libraries and its bindings report in its own panel, and
 * neither it nor any other plugin has items in the Plugins panel, whatever
 * its placement.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding, PluginMetadata } from "@admin/types/branding";

/** The Page Builder as its metadata reaches the admin, placed as it asks. */
function pageBuilder(placement?: string): PluginMetadata {
  return {
    name: "@nextlyhq/plugin-page-builder",
    version: "1.0.0",
    enabled: true,
    ...(placement === undefined ? {} : { placement }),
    appearance: { icon: "Layout", label: "Page Builder" },
    collections: [],
    panel: {
      groups: [
        { id: "library", label: "Library" },
        { id: "checks", label: "Checks" },
      ],
    },
    menu: [
      {
        label: "Patterns",
        to: "/admin/collections/patterns",
        group: "library",
        count: { collection: "patterns" },
      },
      {
        label: "Components",
        to: "/admin/collections/components",
        group: "library",
        count: { collection: "components" },
      },
      {
        label: "Layouts",
        to: "/admin/collections/layouts",
        group: "library",
        count: { collection: "layouts" },
      },
      {
        label: "Templates",
        to: "/admin/collections/templates",
        group: "library",
        count: { collection: "templates" },
      },
      {
        label: "Connected fields to fix",
        to: "/admin/plugins/nextlyhq-plugin-page-builder/bindings-to-fix",
        group: "checks",
        badge: { attention: "page-builder/bindings-to-fix" },
      },
    ],
  } as PluginMetadata;
}

/** A plugin naming no place, which an older server sends as it is. */
const SEO = {
  name: "@acme/seo",
  version: "1.0.0",
  enabled: true,
  appearance: { label: "SEO" },
  collections: [],
  menu: [{ label: "Redirects", to: "/admin/plugins/acme-seo/redirects" }],
} as PluginMetadata;

const PAGE_BUILDER_ITEMS = [
  "Patterns",
  "Components",
  "Layouts",
  "Templates",
  "Connected fields to fix",
];

let branding = { plugins: [] } as unknown as AdminBranding;

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => true,
    capabilities: {
      canViewCollections: true,
      canManageSettings: true,
      isSuperAdmin: false,
      collections: {},
    },
  }),
}));
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data: { items: [] },
    isLoading: false,
    isError: false,
  }),
}));

import { SidebarProvider } from "@admin/components/layout/sidebar";

import { SubSidebarContent } from "../SubSidebarContent";

/** Every Settings gate passed: these tests are about other panels. */
const EVERY_SETTINGS_GATE = {
  hasPermission: () => true,
  canAccessApiKeys: true,
  canAccessWebhooks: true,
  isSuperAdmin: true,
};

afterEach(cleanup);

function renderPluginsPanel(plugins: PluginMetadata[]) {
  branding = { plugins } as unknown as AdminBranding;
  return render(
    <SidebarProvider defaultOpen>
      <SubSidebarContent
        selectedMain="plugins"
        standaloneLabel=""
        hasCollectionsSection
        hasSinglesSection
        pluginSearch=""
        onPluginSearchChange={() => undefined}
        isActive={() => false}
        hasPermission={() => true}
        navAccess={EVERY_SETTINGS_GATE}
        pluginCollectionsForSection={[]}
        showBuilder
      />
    </SidebarProvider>
  );
}

describe("the Plugins panel beside a standalone Page Builder", () => {
  it.each([
    ["placed standalone", "standalone"],
    ["placed nowhere", "none"],
    ["placed in the retired Plugins place", "plugins"],
    ["naming no place", undefined],
  ])("lists none of the Page Builder's items when it is %s", (_why, place) => {
    renderPluginsPanel([pageBuilder(place), SEO]);
    for (const label of [...PAGE_BUILDER_ITEMS, "Redirects"]) {
      expect(screen.queryByRole("link", { name: label }), label).toBeNull();
    }
    expect(screen.queryByText("Page Builder")).toBeNull();
    // The control: the panel drew its own links.
    expect(
      screen.getByRole("link", { name: /installed plugins/i })
    ).toBeDefined();
  });
});

describe("the Plugins panel", () => {
  it("is a navigation landmark of its own name, holding every destination", () => {
    renderPluginsPanel([SEO]);
    const panel = screen.getByRole("navigation", { name: "Plugins" });
    const links = within(panel).getAllByRole("link");
    expect(links).toEqual(screen.getAllByRole("link"));
    expect(links.map(link => link.textContent)).toContain("Browse plugins");
  });
});
