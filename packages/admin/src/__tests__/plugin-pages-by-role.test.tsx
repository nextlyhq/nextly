/**
 * What a plugin's panel lists and which of its pages open for someone holding
 * a role's permissions, asked of the menu resolver, the page registry and the
 * route guard the admin runs, with an item and a page for any one of several
 * permissions among them.
 *
 * The plugin declares the Page Builder's panel and pages, and the first person
 * holds what its ready-made client roles, Content editor and Page builder,
 * hold of what those ask; the plugin's `client-roles.integration.test.ts`
 * says they hold exactly that, read from the roles a site seeds.
 */
import { render, screen } from "@admin/__tests__/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PermissionGuard } from "@admin/components/guards/PermissionGuard";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { resolveVisibleMenuItems } from "@admin/lib/plugins/menu";
import {
  clearPluginPages,
  matchPluginPage,
  registerPluginPages,
} from "@admin/lib/plugins/plugin-route-registry";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import type { PluginMetadata } from "@admin/types/branding";

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: vi.fn(),
}));

const CLIENT_ROLE = [
  "read-components",
  "read-patterns",
  "read-templates",
  "update-pages",
];
const SETTINGS = ["manage-page-builder-site", "update-site-style"];
const AT = "/admin/plugins/nextlyhq-plugin-page-builder";

const PLUGIN = {
  name: "@nextlyhq/plugin-page-builder",
  collections: [],
  placement: "standalone",
  menu: [
    {
      label: "Components",
      to: "/admin/collections/components",
      requiredPermission: "read-components",
    },
    {
      label: "Sections",
      to: "/admin/collections/patterns",
      requiredPermission: "read-patterns",
    },
    {
      label: "Collection templates",
      to: "/admin/collections/templates",
      requiredPermission: "read-templates",
    },
    { label: "Settings", to: `${AT}/settings`, requiredPermission: SETTINGS },
    {
      label: "Missing fields",
      to: `${AT}/bindings-to-fix`,
      requiredPermission: "update-pages",
    },
  ],
  pages: [
    {
      path: "/overview",
      component: "@acme/p/admin#Overview",
      requiredPermission: "update-pages",
    },
    {
      path: "/bindings-to-fix",
      component: "@acme/p/admin#Bindings",
      requiredPermission: "update-pages",
    },
    {
      path: "/fonts",
      component: "@acme/p/admin#Fonts",
      requiredPermission: "update-site-style",
    },
    {
      path: "/settings",
      component: "@acme/p/admin#Settings",
      requiredPermission: SETTINGS,
    },
  ],
} satisfies PluginMetadata;

/** What the panel lists for someone holding `held`. */
function listed(held: readonly string[]): string[] {
  return resolveVisibleMenuItems([PLUGIN], slug => held.includes(slug)).map(
    item => item.label
  );
}

/** Which of the plugin's pages open for them, by the guard on each route. */
function opened(held: readonly string[]): string[] {
  vi.mocked(useCurrentUserPermissions).mockReturnValue({
    hasPermission: (slug: string) => held.includes(slug),
    canAccessCollection: () => false,
    isLoading: false,
    hasAnswer: true,
    error: null,
    content: {
      isLoading: false,
      hasAnswer: true,
      error: null,
      isPlaceholder: false,
    },
    retry: vi.fn(),
  } as unknown as ReturnType<typeof useCurrentUserPermissions>);
  return PLUGIN.pages
    .map(({ path }) => path)
    .filter(path => {
      const required = matchPluginPage(`${AT}${path}`)?.requiredPermission;
      if (required === undefined) throw new Error(`${path} has no guard`);
      const { unmount } = render(
        <PermissionGuard requiredPermission={required}>
          <span>the page</span>
        </PermissionGuard>
      );
      const isOpen = screen.queryByText("the page") !== null;
      // Refused in words where it isn't, rather than still being decided.
      if (!isOpen) screen.getByText("You don't have access to this page");
      unmount();
      return isOpen;
    });
}

beforeEach(() => {
  registerPluginPages(pluginSlug(PLUGIN.name), PLUGIN.pages);
});

afterEach(() => {
  clearPluginPages();
});

describe("a plugin's panel and pages, for what a role holds", () => {
  it("lists a client role the libraries and Missing fields, and opens neither Settings nor Fonts", () => {
    expect(listed(CLIENT_ROLE)).toEqual([
      "Components",
      "Sections",
      "Collection templates",
      "Missing fields",
    ]);
    expect(opened(CLIENT_ROLE)).toEqual(["/overview", "/bindings-to-fix"]);
  });

  it("lists and opens Settings for the same role given either permission it is for", () => {
    const site = [...CLIENT_ROLE, "manage-page-builder-site"];
    expect(listed(site)).toContain("Settings");
    expect(opened(site)).toEqual([
      "/overview",
      "/bindings-to-fix",
      "/settings",
    ]);
    const design = [...CLIENT_ROLE, "update-site-style"];
    expect(listed(design)).toContain("Settings");
    expect(opened(design)).toEqual([
      "/overview",
      "/bindings-to-fix",
      "/fonts",
      "/settings",
    ]);
  });
});
