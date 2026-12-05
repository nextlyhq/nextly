/**
 * The desktop sidebar's panels list the plugins' own menu items
 * (`contributes.admin.menu`) in the place each item names, and nowhere else:
 * Settings' own list, the Users group inside Settings, a plugin's own panel.
 * An item placed nowhere, or by a place since retired ("plugins"), is drawn in
 * no panel, and the Plugins panel draws no plugin's items or collections.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding, PluginMetadata } from "@admin/types/branding";
import type { ApiCollection } from "@admin/types/entities";

let branding: AdminBranding = { plugins: [] } as AdminBranding;
let collections: ApiCollection[] = [];

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => true,
    capabilities: {
      canViewCollections: true,
      canManageSettings: true,
      isSuperAdmin: true,
      collections: {},
    },
  }),
}));
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data: { items: collections },
    isLoading: false,
    isError: false,
  }),
}));

import { SidebarProvider } from "@admin/components/layout/sidebar";

import type { MainMenuCategory } from "../sidebar-types";
import { SubSidebarContent } from "../SubSidebarContent";

afterEach(() => {
  cleanup();
  branding = { plugins: [] } as AdminBranding;
  collections = [];
});

/** A plugin placed as given, its one item placed as given. */
function pluginWithItem(
  name: string,
  placement: string | undefined,
  item: { label: string; section?: string }
): PluginMetadata {
  return {
    name,
    enabled: true,
    ...(placement === undefined ? {} : { placement }),
    collections: [],
    menu: [
      {
        label: item.label,
        to: `/admin/plugins/${name}/${item.label.toLowerCase().replace(/ /g, "-")}`,
        ...(item.section === undefined ? {} : { section: item.section }),
      },
    ],
  } as PluginMetadata;
}

/** Every item, each in a different place, as one site could have them. */
const PLACED = [
  pluginWithItem("settings-plugin", "settings", { label: "Site report" }),
  pluginWithItem("users-plugin", "settings", {
    label: "People report",
    section: "users",
  }),
  pluginWithItem("nowhere-plugin", "none", { label: "Hidden report" }),
  pluginWithItem("old-plugin", undefined, {
    label: "Old report",
    section: "plugins",
  }),
  pluginWithItem("unplaced-plugin", undefined, { label: "Unplaced report" }),
  pluginWithItem("own-plugin", "standalone", { label: "Own report" }),
];

function renderPanel(selectedMain: MainMenuCategory, search = "") {
  return render(
    <SidebarProvider defaultOpen>
      <SubSidebarContent
        selectedMain={selectedMain}
        standaloneLabel=""
        contentSearch=""
        onContentSearchChange={() => undefined}
        hasCollectionsSection
        hasSinglesSection
        pluginSearch={search}
        onPluginSearchChange={() => undefined}
        isActive={() => false}
        hasPermission={() => true}
        canAccessApiKeys
        canAccessWebhooks
        pluginCollectionsForSection={[]}
        showBuilder
      />
    </SidebarProvider>
  );
}

/** The People group of the Settings panel: its heading's own block. */
function peopleGroup(): HTMLElement {
  return screen.getByText("People").parentElement as HTMLElement;
}

describe("the Settings panel", () => {
  it("draws an item placed in Users inside the Users group, and not in Settings' own list", () => {
    branding = { plugins: PLACED } as AdminBranding;
    renderPanel("settings");

    const people = within(peopleGroup());
    expect(people.getByRole("link", { name: "People report" })).toBeDefined();
    // Drawn once in the whole panel: inside the group, not again below it.
    expect(screen.getAllByRole("link", { name: "People report" })).toHaveLength(
      1
    );
  });

  it("draws an item placed in Settings in its own list, not in the Users group", () => {
    branding = { plugins: PLACED } as AdminBranding;
    renderPanel("settings");

    expect(screen.getByRole("link", { name: "Site report" })).toBeDefined();
    expect(
      within(peopleGroup()).queryByRole("link", { name: "Site report" })
    ).toBeNull();
  });

  it("draws no item placed nowhere, by a retired place, or by none at all", () => {
    branding = { plugins: PLACED } as AdminBranding;
    renderPanel("settings");

    for (const label of ["Hidden report", "Old report", "Unplaced report"]) {
      expect(screen.queryByRole("link", { name: label }), label).toBeNull();
    }
  });
});

describe("the desktop Plugins panel", () => {
  it("draws no plugin's menu items, wherever they are placed", () => {
    branding = { plugins: PLACED } as AdminBranding;
    renderPanel("plugins");

    for (const plugin of PLACED) {
      const [item] = plugin.menu ?? [];
      expect(
        screen.queryByRole("link", { name: item?.label }),
        item?.label
      ).toBeNull();
    }
    // The control: the panel drew its own links, so their absence above is
    // not an empty panel's.
    expect(
      screen.getByRole("link", { name: /installed plugins/i })
    ).toBeDefined();
    expect(screen.getByRole("link", { name: /browse plugins/i })).toBeDefined();
  });

  it("draws no plugin's collections, wherever they are placed", () => {
    branding = {
      plugins: [
        { name: "@acme/old", collections: ["widgets"], placement: "plugins" },
        { name: "@acme/plain", collections: ["gadgets"] },
        { name: "@acme/nowhere", collections: ["gizmos"], placement: "none" },
      ],
    } as AdminBranding;
    collections = [
      { id: "c1", name: "widgets", labels: { plural: "Widgets" } },
      { id: "c2", name: "gadgets", labels: { plural: "Gadgets" } },
      { id: "c3", name: "gizmos", labels: { plural: "Gizmos" } },
    ].map(c => ({
      ...c,
      admin: { isPlugin: true, group: "Acme" },
    })) as unknown as ApiCollection[];
    renderPanel("plugins");

    for (const name of ["Widgets", "Gadgets", "Gizmos"]) {
      expect(screen.queryByRole("link", { name }), name).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /acme/i })).toBeNull();
  });
});

describe("a standalone plugin's own panel", () => {
  it("draws the items placed in it, and no other plugin's", () => {
    branding = { plugins: PLACED } as AdminBranding;
    renderPanel("standalone-own-plugin");

    expect(screen.getByRole("link", { name: "Own report" })).toBeDefined();
    for (const label of ["Site report", "People report", "Hidden report"]) {
      expect(screen.queryByRole("link", { name: label }), label).toBeNull();
    }
  });
});

describe("a plugin's own panel", () => {
  it("names its menu by the plugin without repeating the panel's title over it", () => {
    render(
      <SidebarProvider defaultOpen>
        <SubSidebarContent
          selectedMain="standalone-acme"
          standaloneLabel="Acme"
          contentSearch=""
          onContentSearchChange={() => undefined}
          hasCollectionsSection
          hasSinglesSection
          pluginSearch=""
          onPluginSearchChange={() => undefined}
          isActive={() => false}
          hasPermission={() => true}
          canAccessApiKeys
          canAccessWebhooks
          pluginCollectionsForSection={
            [
              { id: "c1", name: "forms", labels: { plural: "Forms" } },
            ] as unknown as ApiCollection[]
          }
          showBuilder
        />
      </SidebarProvider>
    );

    // The panel's own title band says "Acme" already; the content under it
    // does not say it a second time.
    expect(screen.queryByText("Acme")).toBeNull();
    // Assistive technology still hears whose menu it is.
    const nav = screen.getByRole("navigation", { name: "Acme" });
    expect(nav).toContainElement(screen.getByRole("link", { name: "Forms" }));
  });

  it("draws its collections with the icon every panel draws for a collection", () => {
    render(
      <SidebarProvider defaultOpen>
        <SubSidebarContent
          selectedMain="standalone-forms"
          standaloneLabel="Forms"
          contentSearch=""
          onContentSearchChange={() => undefined}
          hasCollectionsSection
          hasSinglesSection
          pluginSearch=""
          onPluginSearchChange={() => undefined}
          isActive={() => false}
          hasPermission={() => true}
          canAccessApiKeys
          canAccessWebhooks
          pluginCollectionsForSection={
            [
              { id: "c1", name: "forms", labels: { plural: "Forms" } },
              {
                id: "c2",
                name: "submissions",
                labels: { plural: "Submissions" },
                admin: { icon: "Archive" },
              },
            ] as unknown as ApiCollection[]
          }
          showBuilder
        />
      </SidebarProvider>
    );

    const iconOf = (name: string) =>
      screen.getByRole("link", { name }).querySelector("svg");
    // No icon set: the list, muted, as the Content panel draws one.
    expect(iconOf("Forms")).toHaveClass("lucide-list", "text-muted-foreground");
    expect(iconOf("Forms")).not.toHaveClass("lucide-database");
    // A set icon is kept.
    expect(iconOf("Submissions")).toHaveClass("lucide-archive");
  });
});
