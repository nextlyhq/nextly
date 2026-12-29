import { describe, expect, it, vi } from "vitest";

import type { PluginDefinition } from "./plugin-context";
import {
  pluginLandingWarnings,
  pluginPlaceWarnings,
  reportPluginLandingWarnings,
  resolvePluginLanding,
  resolvePluginSettingsPage,
  resolvedItemPlace,
  resolvedPagePlace,
  resolvedPluginPlacement,
} from "./plugin-landing";

/**
 * A standalone plugin `@acme/reports` (admin slug `acme-reports`) owning the
 * `reports` and `exports` collections and an `overview` page, with whatever
 * else a test adds.
 */
function reportsPlugin(
  extra: Partial<{
    landing: string;
    placement: string;
    collections: string[];
    menu: Array<{ label: string; to: string; section?: string }>;
    enabled: boolean;
  }> = {}
): PluginDefinition {
  const collections = extra.collections ?? ["reports", "exports"];
  // A plain object rather than `definePlugin`, whose module brings the
  // runtime with it; `renameMap` is what `rename` sets.
  return {
    name: "@acme/reports",
    version: "1.0.0",
    nextly: "*",
    ...(extra.enabled === undefined ? {} : { enabled: extra.enabled }),
    admin: {
      placement: extra.placement ?? "standalone",
      ...(extra.landing === undefined ? {} : { landing: extra.landing }),
    },
    contributes: {
      collections: collections.map(slug => ({ slug }) as never),
      admin: {
        pages: [{ path: "overview", component: "@acme/reports/admin#Page" }],
        ...(extra.menu ? { menu: extra.menu } : {}),
      },
    },
  } as unknown as PluginDefinition;
}

describe("resolvePluginLanding", () => {
  it("resolves one of the plugin's own pages, with its query", () => {
    expect(
      resolvePluginLanding(
        reportsPlugin({ landing: "/admin/plugins/acme-reports/overview?x=1" }),
        undefined
      )
    ).toEqual({
      kind: "resolved",
      href: "/admin/plugins/acme-reports/overview?x=1",
    });
  });

  it("resolves a page nobody may frame at its own address, and not at the plugins' one", () => {
    const plugin = reportsPlugin();
    const pages = plugin.contributes?.admin?.pages ?? [];
    pages.push({
      path: "/hand-over",
      component: "@acme/reports/admin#HandOver",
      forbidsFraming: true,
    });
    const at = (landing: string) =>
      ({ ...plugin, admin: { landing } }) as PluginDefinition;
    const own = "/admin/alone/acme-reports/hand-over?x=1";
    expect(resolvePluginLanding(at(own), undefined)).toEqual({
      kind: "resolved",
      href: own,
    });
    expect(
      resolvePluginSettingsPage(
        { ...plugin, admin: { settingsPage: own } } as PluginDefinition,
        undefined
      )
    ).toEqual({ kind: "resolved", href: own });
    // Neither address answers for the other's pages.
    for (const wrong of [
      "/admin/plugins/acme-reports/hand-over",
      "/admin/alone/acme-reports/overview",
      "/admin/alone/other/hand-over",
    ]) {
      expect(resolvePluginLanding(at(wrong), undefined).kind).not.toBe(
        "resolved"
      );
    }
  });

  it("resolves one of its own collections through the host's rename", () => {
    const declared = reportsPlugin({ landing: "/admin/collections/exports" });
    // The control: unrenamed, the declared slug is the address.
    expect(resolvePluginLanding(declared, undefined)).toEqual({
      kind: "resolved",
      href: "/admin/collections/exports",
    });
    const renamed = { ...declared, renameMap: { exports: "data-exports" } };
    expect(resolvePluginLanding(renamed, undefined)).toEqual({
      kind: "resolved",
      href: "/admin/collections/data-exports",
    });
    // A site writing an override knows the slug it registered.
    expect(
      resolvePluginLanding(renamed, {
        landing: "/admin/collections/data-exports",
      })
    ).toEqual({ kind: "resolved", href: "/admin/collections/data-exports" });
  });

  it("follows the declared slug when renames chain onto another's name", () => {
    // `reports` is registered as `exports`, and the declared `exports` as
    // `data-exports`: the plugin's `exports` is the latter, whichever of its
    // collections it declares first.
    const renameMap = { reports: "exports", exports: "data-exports" };
    for (const collections of [
      ["reports", "exports"],
      ["exports", "reports"],
    ]) {
      const chained = {
        ...reportsPlugin({
          landing: "/admin/collections/exports",
          collections,
        }),
        renameMap,
      };
      expect(resolvePluginLanding(chained, undefined)).toEqual({
        kind: "resolved",
        href: "/admin/collections/data-exports",
      });
    }
  });

  it("refuses a page the plugin does not register, or another plugin's", () => {
    for (const landing of [
      "/admin/plugins/acme-reports/missing",
      "/admin/plugins/acme-other/overview",
      "/admin/collections/posts",
      "/admin/media",
      "overview",
    ]) {
      expect(
        resolvePluginLanding(reportsPlugin({ landing }), undefined)
      ).toEqual({ kind: "unknown", declared: landing, source: "plugin" });
    }
  });

  it("lets the site's override win over the plugin's own", () => {
    expect(
      resolvePluginLanding(
        reportsPlugin({ landing: "/admin/collections/reports" }),
        { landing: "/admin/plugins/acme-reports/overview" }
      )
    ).toEqual({
      kind: "resolved",
      href: "/admin/plugins/acme-reports/overview",
    });
  });

  it("is unset when neither names one", () => {
    expect(resolvePluginLanding(reportsPlugin(), undefined)).toEqual({
      kind: "unset",
    });
  });
});

describe("pluginLandingWarnings", () => {
  const menu = [
    { label: "Overview", to: "/admin/plugins/acme-reports/overview" },
  ];

  it("warns in development for a standalone plugin with no landing and no collections", () => {
    const plugin = reportsPlugin({ collections: [], menu });
    expect(pluginLandingWarnings([plugin], undefined, "development")).toEqual([
      expect.objectContaining({
        kind: "plugin-landing-missing",
        plugin: "@acme/reports",
      }),
    ]);
  });

  it("says nothing of a missing landing where something else answers it", () => {
    const quiet = [
      // It has collections to open.
      reportsPlugin({ menu }),
      // It names a landing.
      reportsPlugin({
        collections: [],
        menu,
        landing: "/admin/plugins/acme-reports/overview",
      }),
      // It is not standalone.
      reportsPlugin({ collections: [], menu, placement: "plugins" }),
      // Its only item is listed in another section's panel.
      reportsPlugin({
        collections: [],
        menu: [{ ...menu[0], section: "settings" }],
      }),
      // It is off.
      reportsPlugin({ collections: [], menu, enabled: false }),
    ];
    for (const plugin of quiet) {
      expect(pluginLandingWarnings([plugin], undefined, "development")).toEqual(
        []
      );
    }
  });

  it("reads the site's placement override", () => {
    const plugin = reportsPlugin({
      collections: [],
      menu,
      placement: "plugins",
    });
    expect(
      pluginLandingWarnings(
        [plugin],
        { "acme-reports": { placement: "standalone" } },
        "development"
      ).map(w => w.kind)
    ).toEqual(["plugin-landing-missing"]);
  });

  it("warns for a landing naming an unregistered page or an unowned collection", () => {
    for (const landing of [
      "/admin/plugins/acme-reports/missing",
      "/admin/collections/posts",
    ]) {
      const warnings = pluginLandingWarnings(
        [reportsPlugin({ landing })],
        undefined,
        "development"
      );
      expect(warnings).toEqual([
        expect.objectContaining({ kind: "plugin-landing-unknown" }),
      ]);
      expect(warnings[0].message).toContain(landing);
    }
  });

  it("names the site's override when that is what is wrong", () => {
    const [warning] = pluginLandingWarnings(
      [reportsPlugin()],
      { "acme-reports": { landing: "/admin/collections/posts" } },
      "development"
    );
    expect(warning.message).toContain("pluginOverrides");
  });

  it("reports a dropped landing as missing too, when nothing else answers it", () => {
    const plugin = reportsPlugin({
      collections: [],
      menu,
      landing: "/admin/plugins/acme-reports/missing",
    });
    expect(
      pluginLandingWarnings([plugin], undefined, "development").map(w => w.kind)
    ).toEqual(["plugin-landing-unknown", "plugin-landing-missing"]);
  });

  it("is silent when the landing is valid", () => {
    const valid = [
      reportsPlugin({
        collections: [],
        menu,
        landing: "/admin/plugins/acme-reports/overview",
      }),
      reportsPlugin({ menu, landing: "/admin/collections/reports" }),
    ];
    expect(pluginLandingWarnings(valid, undefined, "development")).toEqual([]);
  });

  it("is silent outside development", () => {
    const plugins = [
      reportsPlugin({ collections: [], menu }),
      reportsPlugin({ landing: "/admin/collections/posts" }),
    ];
    // The control: the same plugins are reported in development.
    expect(
      pluginLandingWarnings(plugins, undefined, "development")
    ).toHaveLength(2);
    for (const env of ["production", "test", undefined]) {
      expect(pluginLandingWarnings(plugins, undefined, env)).toEqual([]);
    }
  });
});

describe("reportPluginLandingWarnings", () => {
  const menu = [
    { label: "Overview", to: "/admin/plugins/acme-reports/overview" },
  ];
  const logger = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });

  it("hands each development warning to the logger it is given", () => {
    const host = logger();
    reportPluginLandingWarnings(
      [reportsPlugin({ collections: [], menu })],
      undefined,
      "development",
      host
    );
    expect(host.warn).toHaveBeenCalledTimes(1);
    expect(host.warn.mock.calls[0][1]).toEqual({
      kind: "plugin-landing-missing",
      plugin: "@acme/reports",
    });
  });

  it("says nothing outside development", () => {
    const host = logger();
    reportPluginLandingWarnings(
      [reportsPlugin({ collections: [], menu })],
      undefined,
      "production",
      host
    );
    expect(host.warn).not.toHaveBeenCalled();
  });
});

/**
 * `@acme/places` (admin slug `acme-places`), with the pages `overview`,
 * `settings` and `import`, a `notes` collection, and whatever placement and
 * menu a test gives it.
 */
function placesPlugin(
  extra: Partial<{
    placement: string;
    menu: Array<{
      label: string;
      to: string;
      section?: string;
      collection?: string;
      children?: Array<{ label: string; to: string }>;
    }>;
    pageSections: Record<string, string>;
    settingsPage: string;
    landing: string;
    enabled: boolean;
  }> = {}
): PluginDefinition {
  return {
    name: "@acme/places",
    version: "1.0.0",
    nextly: "*",
    ...(extra.enabled === undefined ? {} : { enabled: extra.enabled }),
    admin: {
      ...(extra.placement === undefined ? {} : { placement: extra.placement }),
      ...(extra.settingsPage === undefined
        ? {}
        : { settingsPage: extra.settingsPage }),
      ...(extra.landing === undefined ? {} : { landing: extra.landing }),
    },
    contributes: {
      collections: [{ slug: "notes" } as never],
      admin: {
        pages: ["overview", "settings", "import"].map(path => ({
          path,
          component: "@acme/places/admin#Page",
          ...(extra.pageSections?.[path] === undefined
            ? {}
            : { section: extra.pageSections[path] }),
        })),
        ...(extra.menu ? { menu: extra.menu } : {}),
      },
    },
  } as unknown as PluginDefinition;
}

const OVERVIEW = "/admin/plugins/acme-places/overview";
const SETTINGS = "/admin/plugins/acme-places/settings";

describe("resolvedPluginPlacement", () => {
  it("names no place when neither the site nor the plugin names one", () => {
    expect(resolvedPluginPlacement(placesPlugin(), undefined)).toBe("none");
  });

  it("reads the retired Plugins place as no place", () => {
    expect(
      resolvedPluginPlacement(placesPlugin({ placement: "plugins" }), undefined)
    ).toBe("none");
    expect(
      resolvedPluginPlacement(placesPlugin({ placement: "settings" }), {
        placement: "plugins" as never,
      })
    ).toBe("none");
  });

  it("keeps each named place, the site's override winning", () => {
    for (const place of [
      "standalone",
      "collections",
      "singles",
      "users",
      "settings",
      "none",
    ]) {
      expect(
        resolvedPluginPlacement(placesPlugin({ placement: place }), undefined)
      ).toBe(place);
    }
    expect(
      resolvedPluginPlacement(placesPlugin({ placement: "standalone" }), {
        placement: "users",
      })
    ).toBe("users");
  });
});

describe("resolvedItemPlace", () => {
  const item = { label: "Settings", to: SETTINGS };

  it("takes the item's own place over its plugin's", () => {
    expect(
      resolvedItemPlace(
        placesPlugin({ placement: "standalone" }),
        { ...item, section: "settings" },
        undefined
      )
    ).toEqual({ place: "settings", named: true });
  });

  it("defers to the plugin's place, and to no place without one", () => {
    expect(
      resolvedItemPlace(placesPlugin({ placement: "users" }), item, undefined)
    ).toEqual({ place: "users", named: true });
    expect(resolvedItemPlace(placesPlugin(), item, undefined)).toEqual({
      place: "none",
      named: false,
    });
  });

  it("reads Plugins, and a section no longer offered, as no place", () => {
    for (const section of ["plugins", "dashboard", "media"]) {
      expect(
        resolvedItemPlace(
          placesPlugin({ placement: "standalone" }),
          // A value a JavaScript plugin or an older one may still write.
          { ...item, section: section as never },
          undefined
        )
      ).toEqual({ place: "none", named: false });
    }
  });

  it("counts an explicit none as a named place", () => {
    expect(
      resolvedItemPlace(
        placesPlugin({ placement: "standalone" }),
        { ...item, section: "none" },
        undefined
      )
    ).toEqual({ place: "none", named: true });
  });

  it("lets the site move one item, by its address, over everything else", () => {
    const plugin = placesPlugin({ placement: "standalone" });
    const override = {
      placement: "settings" as const,
      items: { [SETTINGS]: { placement: "standalone" as const } },
    };
    expect(
      resolvedItemPlace(plugin, { ...item, section: "users" }, override)
    ).toEqual({ place: "standalone", named: true });
    // Another item follows the whole-plugin override.
    expect(resolvedItemPlace(plugin, { to: OVERVIEW }, override)).toEqual({
      place: "settings",
      named: true,
    });
  });

  it("lets the site move the whole plugin, where an item names no place of its own", () => {
    expect(
      resolvedItemPlace(placesPlugin({ placement: "standalone" }), item, {
        placement: "singles",
      })
    ).toEqual({ place: "singles", named: true });
  });
});

describe("resolvedPagePlace", () => {
  it("takes the place of a menu item linking to the page", () => {
    const plugin = placesPlugin({
      placement: "standalone",
      menu: [{ label: "Settings", to: SETTINGS, section: "settings" }],
    });
    expect(resolvedPagePlace(plugin, { path: "settings" }, undefined)).toEqual({
      place: "settings",
      named: true,
    });
  });

  it("follows a child item's parent", () => {
    const plugin = placesPlugin({
      menu: [
        {
          label: "Places",
          to: OVERVIEW,
          section: "users",
          children: [{ label: "Settings", to: `${SETTINGS}?tab=general` }],
        },
      ],
    });
    expect(resolvedPagePlace(plugin, { path: "settings" }, undefined)).toEqual({
      place: "users",
      named: true,
    });
  });

  it("without a placed item, takes its own section, then its plugin's place", () => {
    const plugin = placesPlugin({
      placement: "standalone",
      pageSections: { import: "settings" },
    });
    expect(
      resolvedPagePlace(
        plugin,
        { path: "import", section: "settings" },
        undefined
      )
    ).toEqual({
      place: "settings",
      named: true,
    });
    expect(resolvedPagePlace(plugin, { path: "overview" }, undefined)).toEqual({
      place: "standalone",
      named: true,
    });
  });

  it("has no place when nothing names one", () => {
    expect(
      resolvedPagePlace(placesPlugin(), { path: "overview" }, undefined)
    ).toEqual({ place: "none", named: false });
  });

  /**
   * A linking item's place comes ahead of the plugin's, a deliberate none
   * included: a page whose every linking item is put nowhere, by the site or
   * by the plugin, is nowhere, rather than falling back to the plugin's
   * placement and keeping it an entry in the main menu.
   */
  it("is nowhere by choice when every item linking to it is, though its plugin is placed", () => {
    const plugin = placesPlugin({
      placement: "standalone",
      menu: [{ label: "Overview", to: OVERVIEW }],
    });
    expect(
      resolvedPagePlace(
        plugin,
        { path: "overview" },
        { items: { [OVERVIEW]: { placement: "none" } } }
      )
    ).toEqual({ place: "none", named: true });
    const byThePlugin = placesPlugin({
      placement: "standalone",
      menu: [{ label: "Overview", to: OVERVIEW, section: "none" }],
    });
    expect(
      resolvedPagePlace(byThePlugin, { path: "overview" }, undefined)
    ).toEqual({ place: "none", named: true });
  });
});

describe("pluginPlaceWarnings", () => {
  const noCollectionPlace = (slug: string) =>
    `Plugin @acme/places's collection ${slug} has no place in the menu. ` +
    `Name a place in its admin config (admin.placement) to show it.`;
  const noPlace = (page: string) =>
    `Plugin @acme/places's page ${page} has no place in the menu. ` +
    `It opens only from Installed. Name a place in its admin menu to show it.`;

  it("warns in development for each page with no place, in the words developers see", () => {
    const plugin = placesPlugin({
      menu: [{ label: "Settings", to: SETTINGS, section: "settings" }],
    });
    expect(pluginPlaceWarnings([plugin], undefined, "development")).toEqual([
      {
        kind: "plugin-page-no-place",
        plugin: "@acme/places",
        message: noPlace("overview"),
      },
      {
        kind: "plugin-page-no-place",
        plugin: "@acme/places",
        message: noPlace("import"),
      },
      {
        kind: "plugin-collection-no-place",
        plugin: "@acme/places",
        message: noCollectionPlace("notes"),
      },
    ]);
  });

  it("warns for a page whose only place was Plugins, from the site's override too", () => {
    const named = placesPlugin({ placement: "standalone" });
    const warnings = pluginPlaceWarnings(
      [named],
      { "acme-places": { placement: "plugins" as never } },
      "development"
    );
    expect(warnings.map(w => w.message)).toEqual([
      noPlace("overview"),
      noPlace("settings"),
      noPlace("import"),
      noCollectionPlace("notes"),
    ]);
  });

  it("is silent for pages that have a place, or are put nowhere by choice", () => {
    const quiet = [
      placesPlugin({ placement: "standalone" }),
      placesPlugin({ placement: "none" }),
      placesPlugin({
        placement: "settings",
        menu: [{ label: "Overview", to: OVERVIEW, section: "none" }],
      }),
      placesPlugin({ enabled: false }),
    ];
    for (const plugin of quiet) {
      expect(pluginPlaceWarnings([plugin], undefined, "development")).toEqual(
        []
      );
    }
  });

  it("warns for an item that names a retired place, though its page has a place", () => {
    const plugin = placesPlugin({
      placement: "standalone",
      menu: [{ label: "Overview", to: OVERVIEW, section: "plugins" }],
    });
    expect(pluginPlaceWarnings([plugin], undefined, "development")).toEqual([
      {
        kind: "plugin-item-retired-place",
        plugin: "@acme/places",
        message:
          `Plugin @acme/places's menu item ${OVERVIEW} names "plugins", which ` +
          `is not a place, so it has no menu link. Name a place for it: ` +
          `standalone, collections, singles, users, settings or none.`,
      },
    ]);
    // The site's override for the item, too.
    const overridden = pluginPlaceWarnings(
      [
        placesPlugin({
          placement: "standalone",
          menu: [{ label: "Overview", to: OVERVIEW }],
        }),
      ],
      {
        "acme-places": {
          items: { [OVERVIEW]: { placement: "plugins" as never } },
        },
      },
      "development"
    );
    expect(overridden.map(w => w.kind)).toEqual(["plugin-item-retired-place"]);
  });

  it("does not warn about a collection a placed menu item links to, or one put nowhere by choice", () => {
    const linked = placesPlugin({
      menu: [
        { label: "Notes", to: "/admin/collections/notes", section: "settings" },
        { label: "Overview", to: OVERVIEW, section: "settings" },
        { label: "Settings", to: SETTINGS, section: "settings" },
        {
          label: "Import",
          to: "/admin/plugins/acme-places/import",
          section: "settings",
        },
      ],
    });
    expect(pluginPlaceWarnings([linked], undefined, "development")).toEqual([]);
    const nowhere = placesPlugin({ placement: "none" });
    expect(pluginPlaceWarnings([nowhere], undefined, "development")).toEqual(
      []
    );
  });

  it("does not warn about a collection a placed item's child links to", () => {
    const viaChild = placesPlugin({
      menu: [
        {
          label: "Overview",
          to: OVERVIEW,
          section: "settings",
          children: [
            { label: "Notes", to: "/admin/collections/notes?view=all" },
          ],
        },
      ],
    });
    const kinds = pluginPlaceWarnings([viaChild], undefined, "development").map(
      w => w.kind
    );
    expect(kinds).not.toContain("plugin-collection-no-place");
    // The control: with the child gone, the collection is warned about.
    const noChild = placesPlugin({
      menu: [{ label: "Overview", to: OVERVIEW, section: "settings" }],
    });
    expect(
      pluginPlaceWarnings([noChild], undefined, "development").map(w => w.kind)
    ).toContain("plugin-collection-no-place");
  });

  it("does not warn about a renamed collection a placed item links to by its served slug", () => {
    const linkedByServedSlug = {
      ...placesPlugin({
        menu: [
          {
            label: "Notes",
            to: "/admin/collections/site-notes",
            section: "collections",
          },
        ],
      }),
      renameMap: { notes: "site-notes" },
    };
    const kinds = pluginPlaceWarnings(
      [linkedByServedSlug],
      undefined,
      "development"
    ).map(w => w.kind);
    expect(kinds).not.toContain("plugin-collection-no-place");
    // The control: a link to another slug leaves the collection unplaced.
    const linkedElsewhere = {
      ...linkedByServedSlug,
      contributes: {
        ...linkedByServedSlug.contributes,
        admin: {
          ...linkedByServedSlug.contributes?.admin,
          menu: [
            {
              label: "Other",
              to: "/admin/collections/other-notes",
              section: "collections",
            },
          ],
        },
      },
    } as PluginDefinition;
    expect(
      pluginPlaceWarnings([linkedElsewhere], undefined, "development").map(
        w => w.kind
      )
    ).toContain("plugin-collection-no-place");
  });

  it("is silent outside development", () => {
    expect(
      pluginPlaceWarnings([placesPlugin()], undefined, "production")
    ).toEqual([]);
  });

  it("refuses a settings page the plugin does not register, and says so", () => {
    const plugin = placesPlugin({
      placement: "standalone",
      settingsPage: "/admin/plugins/acme-places/preferences",
    });
    expect(pluginPlaceWarnings([plugin], undefined, "development")).toEqual([
      {
        kind: "plugin-settings-page-unknown",
        plugin: "@acme/places",
        message:
          `Plugin "@acme/places"'s admin.settingsPage names ` +
          `"/admin/plugins/acme-places/preferences", which is not one of its ` +
          `pages (/admin/plugins/acme-places/<path>). It is ignored.`,
      },
    ]);
  });
});

describe("resolvePluginSettingsPage", () => {
  it("resolves one of the plugin's own pages, wherever it is placed", () => {
    expect(
      resolvePluginSettingsPage(placesPlugin({ settingsPage: SETTINGS }))
    ).toEqual({ kind: "resolved", href: SETTINGS });
  });

  it("refuses a page the plugin does not register, or a collection", () => {
    for (const declared of [
      "/admin/plugins/acme-places/preferences",
      "/admin/plugins/other/settings",
      "/admin/collections/notes",
    ]) {
      expect(
        resolvePluginSettingsPage(placesPlugin({ settingsPage: declared }))
      ).toEqual({ kind: "unknown", declared, source: "plugin" });
    }
  });

  it("is unset when the plugin names none", () => {
    expect(resolvePluginSettingsPage(placesPlugin())).toEqual({
      kind: "unset",
    });
  });
});

describe("reportPluginLandingWarnings, with places", () => {
  it("reports the place warnings beside the landing warnings", () => {
    const host = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    reportPluginLandingWarnings(
      [placesPlugin()],
      undefined,
      "development",
      host
    );
    expect(host.warn.mock.calls.map(call => call[1])).toEqual([
      { kind: "plugin-page-no-place", plugin: "@acme/places" },
      { kind: "plugin-page-no-place", plugin: "@acme/places" },
      { kind: "plugin-page-no-place", plugin: "@acme/places" },
      { kind: "plugin-collection-no-place", plugin: "@acme/places" },
    ]);
  });
});
