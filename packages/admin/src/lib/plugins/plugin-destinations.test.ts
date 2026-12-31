/**
 * Where a plugin's "Open" and "Settings" go: its main page and its settings
 * page where the reader may open them, else where each would go without the
 * mark, and nowhere rather than to a refusal.
 *
 * The fixtures are SEO and Forms as their definitions publish them
 * (packages/plugin-seo/src/plugin.ts, packages/plugin-form-builder/src/plugin.ts).
 */
import { describe, expect, it } from "vitest";

import { buildCapabilities } from "@admin/hooks/useCurrentUserPermissions";
import type { PluginMetadata } from "@admin/types/branding";
import type { CapabilitiesResponse } from "@admin/types/permissions";

import {
  type PluginDestinationReader,
  pluginOpenDestination,
  pluginSettingsDestination,
} from "./plugin-destinations";

const SEO_BASE = "/admin/plugins/nextlyhq-plugin-seo";
const MANAGE_SEO = "manage-seo";

/**
 * SEO: standalone, opening on its Overview, with its own Settings page marked.
 * Every screen asks `manage-seo` but Problems, which everyone may open. Its
 * collections are all internal, so none is listed.
 */
const SEO: PluginMetadata = {
  name: "@nextlyhq/plugin-seo",
  enabled: true,
  placement: "standalone",
  after: "media",
  landing: `${SEO_BASE}/overview`,
  settingsPage: `${SEO_BASE}/settings`,
  appearance: { icon: "Search", label: "SEO" },
  collections: [
    "nx_seo_addresses",
    "nx_seo_redirects",
    "nx_seo_not_found",
    "nx_seo_problems",
    "nx_seo_code_pages",
    "nx_seo_route_values",
  ],
  singles: ["seo-settings"],
  menu: [
    {
      label: "Overview",
      to: `${SEO_BASE}/overview`,
      icon: "LayoutDashboard",
      requiredPermission: MANAGE_SEO,
      section: "standalone",
    },
    {
      label: "Pages",
      to: `${SEO_BASE}/pages`,
      icon: "FileText",
      requiredPermission: MANAGE_SEO,
      section: "standalone",
    },
    {
      label: "Problems",
      to: `${SEO_BASE}/problems`,
      icon: "AlertTriangle",
      section: "standalone",
    },
    {
      label: "Redirects",
      to: `${SEO_BASE}/redirects`,
      icon: "Route",
      requiredPermission: MANAGE_SEO,
      section: "standalone",
    },
    {
      label: "Settings",
      to: `${SEO_BASE}/settings`,
      icon: "Settings",
      requiredPermission: MANAGE_SEO,
      section: "standalone",
    },
  ],
  pages: [
    {
      path: "overview",
      component: "@nextlyhq/plugin-seo/admin#SeoOverviewPage",
      requiredPermission: MANAGE_SEO,
      section: "standalone",
    },
    {
      path: "problems",
      component: "@nextlyhq/plugin-seo/admin#SeoProblemsPage",
      section: "standalone",
    },
    {
      path: "settings",
      component: "@nextlyhq/plugin-seo/admin#SeoSettingsPage",
      requiredPermission: MANAGE_SEO,
      section: "standalone",
    },
  ],
};

/**
 * Forms: standalone, naming no landing and contributing no menu of its own;
 * its panel lists its two collections, Forms first by `admin.order`.
 */
const FORMS: PluginMetadata = {
  name: "@nextlyhq/plugin-form-builder",
  enabled: true,
  placement: "standalone",
  after: "media",
  order: 50,
  appearance: { icon: "FileText", label: "Forms" },
  collections: ["forms", "form-submissions"],
};

/** The collections the admin lists, as its collections query returns them. */
const COLLECTIONS = [
  {
    name: "form-submissions",
    label: "Submissions",
    admin: { isPlugin: true, order: 51 },
  },
  { name: "forms", label: "Forms", admin: { isPlugin: true, order: 50 } },
  // Internal to SEO: never one a reader is sent to.
  {
    name: "nx_seo_redirects",
    label: "Redirects",
    admin: { isPlugin: true, hidden: true },
  },
];

/** The server's answer: the reader may read exactly `readable`. */
function answering(readable: readonly string[]): CapabilitiesResponse {
  return {
    isSuperAdmin: false,
    validUntil: null,
    entities: Object.fromEntries(
      COLLECTIONS.map(({ name }) => [
        name,
        {
          kind: "collection" as const,
          read: readable.includes(name),
          create: false,
          createInDefaultLanguage: false,
          update: false,
          delete: false,
          publish: false,
          unpublish: false,
        },
      ])
    ),
  };
}

/** A reader holding `permissions`, who may read the collections `readable`. */
function reader(
  permissions: readonly string[],
  readable: readonly string[] = []
): PluginDestinationReader {
  return {
    collections: COLLECTIONS,
    capabilities: buildCapabilities([], false, answering(readable)),
    can: permission => permissions.includes(permission),
  };
}

describe("pluginOpenDestination", () => {
  it("opens SEO on its main page for a reader who may open it", () => {
    expect(pluginOpenDestination(SEO, reader([MANAGE_SEO]))).toBe(
      `${SEO_BASE}/overview`
    );
  });

  it("opens SEO on its first page the reader may open when they may not open the main one", () => {
    // Without `manage-seo` only Problems opens, as the rail item would land.
    expect(pluginOpenDestination(SEO, reader([]))).toBe(`${SEO_BASE}/problems`);
  });

  it("opens Forms, which names no main page, on its first collection", () => {
    expect(
      pluginOpenDestination(FORMS, reader([], ["forms", "form-submissions"]))
    ).toBe("/admin/collections/forms");
  });

  it("skips a collection the reader may not read", () => {
    expect(pluginOpenDestination(FORMS, reader([], ["form-submissions"]))).toBe(
      "/admin/collections/form-submissions"
    );
  });

  it("opens nothing when nothing of the plugin's opens for the reader", () => {
    expect(pluginOpenDestination(FORMS, reader([]))).toBeUndefined();
    expect(
      pluginOpenDestination({ ...SEO, menu: undefined }, reader([]))
    ).toBeUndefined();
  });

  it("counts an item wherever it is placed, a placed-nowhere one included", () => {
    // Not standalone, and its one item in no menu: "Open" is still the way to it.
    const reports: PluginMetadata = {
      name: "@acme/reports",
      placement: "none",
      collections: [],
      menu: [
        {
          label: "Reports",
          to: "/admin/plugins/acme-reports/r",
          section: "none",
        },
      ],
    };
    expect(pluginOpenDestination(reports, reader([]))).toBe(
      "/admin/plugins/acme-reports/r"
    );
  });
});

describe("pluginSettingsDestination", () => {
  it("goes to SEO's own Settings page for a reader who may open it", () => {
    expect(pluginSettingsDestination(SEO, reader([MANAGE_SEO]))).toBe(
      `${SEO_BASE}/settings`
    );
  });

  it("goes nowhere for a reader who may not open SEO's Settings page", () => {
    // SEO has no settings component of core's to fall back to.
    expect(pluginSettingsDestination(SEO, reader([]))).toBeUndefined();
  });

  it("goes nowhere for Forms, which has no settings at all", () => {
    expect(
      pluginSettingsDestination(FORMS, reader(["update-settings"]))
    ).toBeUndefined();
  });

  describe("for a plugin with core's settings page and no marked one", () => {
    const withSlot: PluginMetadata = {
      name: "@acme/analytics",
      enabled: true,
      collections: [],
      settings: {
        component: "@acme/analytics/admin#Settings",
        permission: "manage-analytics",
      },
    };

    it("goes to core's settings page where the reader may open it", () => {
      expect(
        pluginSettingsDestination(withSlot, reader(["manage-analytics"]))
      ).toBe("/admin/plugins/acme-analytics/settings");
    });

    it("goes nowhere where they may not", () => {
      expect(pluginSettingsDestination(withSlot, reader([]))).toBeUndefined();
    });

    /**
     * A page of the plugin's own at `settings` is matched before core's
     * settings route, so it is what that address opens, and its permission,
     * not the settings component's, decides who is sent there.
     */
    it("judges the address by the plugin's own page at it, which answers before core's settings route", () => {
      const shadowed: PluginMetadata = {
        ...withSlot,
        pages: [
          {
            path: "settings",
            component: "@acme/analytics/admin#OwnSettings",
            requiredPermission: "configure-analytics",
          },
        ],
      };
      expect(
        pluginSettingsDestination(shadowed, reader(["manage-analytics"]))
      ).toBeUndefined();
      expect(
        pluginSettingsDestination(shadowed, reader(["configure-analytics"]))
      ).toBe("/admin/plugins/acme-analytics/settings");
    });

    it("falls back to it from a marked page the reader may not open", () => {
      const marked: PluginMetadata = {
        ...withSlot,
        settingsPage: "/admin/plugins/acme-analytics/config",
        pages: [
          {
            path: "config",
            component: "@acme/analytics/admin#Config",
            requiredPermission: "configure-analytics",
          },
        ],
      };
      expect(
        pluginSettingsDestination(marked, reader(["manage-analytics"]))
      ).toBe("/admin/plugins/acme-analytics/settings");
      expect(
        pluginSettingsDestination(
          marked,
          reader(["manage-analytics", "configure-analytics"])
        )
      ).toBe("/admin/plugins/acme-analytics/config");
    });
  });
});
