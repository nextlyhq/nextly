/**
 * Where the Page Builder sits in the admin, as the plugin declares it: its
 * own rail item after Forms, opening the overview, which is registered with
 * the permission its route asks; and its panel: the three libraries under
 * Library, each counting the collection it opens, then "Bindings to fix"
 * under Checks with the report's attention badge.
 *
 * Asserted against the plugin's definition, which is what core serializes for
 * the admin, and against what that definition also declares (its
 * collections, its attention items, its pages and routes), since core leaves
 * out a count naming a collection the plugin does not contribute, a badge
 * naming an attention item it does not declare, and a landing naming a page
 * it does not register.
 */
import { describe, expect, it } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PATTERNS_SLUG } from "../collections/patterns";
import { TEMPLATES_SLUG } from "../collections/templates";
import { pageBuilder } from "../plugin";

import { OVERVIEW_ROUTE_PATH } from "./contract";

/**
 * Where the form builder places Forms in the rail (`admin.after` and
 * `admin.order` in `@nextlyhq/plugin-form-builder`), which this package does
 * not depend on.
 */
const FORMS = { after: "media", order: 50 } as const;

/** Where the plugin's own pages are mounted in the admin. */
const PAGES_PREFIX = "/admin/plugins/nextlyhq-plugin-page-builder";

describe("the Page Builder's rail item", () => {
  it("is standalone, right after Forms, and after Media without it", () => {
    const admin = pageBuilder().admin;
    expect(admin?.placement).toBe("standalone");
    // The same anchor as Forms, ordered after it: the rail sorts plugins
    // sharing an anchor by order, lower first.
    expect(admin?.after).toBe(FORMS.after);
    expect(admin?.order).toBeGreaterThan(FORMS.order);
  });

  it("opens the overview, a page the plugin registers for those who edit pages", () => {
    const plugin = pageBuilder();
    const pages = plugin.contributes?.admin?.pages ?? [];
    const overview = pages.find(page => page.path === OVERVIEW_ROUTE_PATH);

    expect(plugin.admin?.landing).toBe(`${PAGES_PREFIX}${OVERVIEW_ROUTE_PATH}`);
    expect(overview).toBeDefined();
    expect(overview?.component).toBe(
      "@nextlyhq/plugin-page-builder/admin#PageBuilderOverview"
    );
    // The permission the bindings page asks, the two being for one reader.
    const bindings = pages.find(page => page.path === "/bindings-to-fix");
    expect(overview?.requiredPermission).toBe("update-pages");
    expect(bindings?.requiredPermission).toBe(overview?.requiredPermission);
  });

  it("reads the overview through a route of its own, asking what its page asks", () => {
    const routes = pageBuilder().contributes?.routes ?? [];
    const route = routes.find(
      candidate => candidate.path === OVERVIEW_ROUTE_PATH
    );
    expect(route?.method).toBe("GET");
    // Resolved through the host's naming of Pages, as the bindings route is:
    // `update` on Pages, under whatever slug the site registered it.
    const permission = route?.requiredPermission;
    if (typeof permission !== "function") {
      throw new Error("the overview route names no permission resolver");
    }
    const scope = {
      plugin: "@nextlyhq/plugin-page-builder",
      collection: (slug: string, action: string) => `${action}-${slug}`,
      single: (slug: string, action: string) => `${action}-${slug}`,
    };
    expect(permission(scope)).toBe("update-pages");
    expect(
      permission({ ...scope, collection: (_slug, action) => `${action}-site` })
    ).toBe("update-site");
  });
});

describe("the Page Builder's panel", () => {
  it("declares Library, then Site, then Checks", () => {
    const panel = pageBuilder().contributes?.admin?.panel;
    expect(panel?.groups).toEqual([
      { id: "library", label: "Library" },
      { id: "site", label: "Site" },
      { id: "checks", label: "Checks" },
    ]);
  });

  it("lists Components, Sections, Collection templates and Settings, then the checks", () => {
    const menu = pageBuilder().contributes?.admin?.menu ?? [];
    const panel = pageBuilder().contributes?.admin?.panel;
    // As the panel draws them: by group, in the groups' order, then as listed.
    const groupOrder = (panel?.groups ?? []).map(group => group.id);
    const drawn = [...menu]
      .sort(
        (a, b) =>
          groupOrder.indexOf(a.group ?? "") - groupOrder.indexOf(b.group ?? "")
      )
      .map(item => item.label);
    // Fonts stays out while its menu item asks one permission and Settings is
    // for two; the rest is the menu's own order.
    expect(drawn.filter(label => label !== "Fonts")).toEqual([
      "Components",
      "Sections",
      "Collection templates",
      "Settings",
      "Missing fields",
    ]);
  });

  it("lists Settings for those who may manage the site, and opens its page to whoever its tabs are for", () => {
    const plugin = pageBuilder();
    const menu = plugin.contributes?.admin?.menu ?? [];
    const pages = plugin.contributes?.admin?.pages ?? [];
    expect(menu.find(item => item.label === "Settings")).toMatchObject({
      group: "site",
      to: `${PAGES_PREFIX}/settings`,
      requiredPermission: "manage-page-builder-site",
    });
    const page = pages.find(candidate => candidate.path === "/settings");
    expect(page).toMatchObject({
      component: "@nextlyhq/plugin-page-builder/admin#PageBuilderSettingsPage",
    });
    // No permission of the page's own: one slug would shut out the people
    // its other tab is for, so the page shows each tab by its own.
    expect(page).not.toHaveProperty("requiredPermission");
    // Where the plugins screen's "Settings" goes.
    expect(plugin.admin).toMatchObject({
      settingsPage: `${PAGES_PREFIX}/settings`,
    });
  });

  it("lists the three libraries under Library, each counting the collection it opens", () => {
    const plugin = pageBuilder();
    const menu = plugin.contributes?.admin?.menu ?? [];
    const contributed = (plugin.contributes?.collections ?? []).map(
      collection => collection.slug
    );
    const libraries = menu.filter(item => item.group === "library");

    expect(libraries.map(item => item.label)).toEqual([
      "Components",
      "Sections",
      "Collection templates",
    ]);
    expect(libraries.map(item => item.collection)).toEqual([
      COMPONENTS_SLUG,
      PATTERNS_SLUG,
      TEMPLATES_SLUG,
    ]);
    for (const item of libraries) {
      // A quiet count, of the collection the item opens, which the plugin
      // contributes; never a badge.
      expect(item.count, item.label).toEqual({ collection: item.collection });
      expect(item.badge, item.label).toBeUndefined();
      expect(contributed, item.label).toContain(item.collection);
      expect(item.to).toBe(`/admin/collections/${item.collection}`);
      // Gated on reading the collection, through `collection`, as before.
      expect(item.requiredPermission, item.label).toBeUndefined();
    }
  });

  it("keeps no Header & footer item: headers and footers are listed in Components", () => {
    const menu = pageBuilder().contributes?.admin?.menu ?? [];
    // Neither by name nor by what it opens: the retired sets' list has no
    // way in from the menu, and nothing is called "Layouts".
    for (const item of menu) {
      expect(item.label).not.toMatch(/header|footer|layout/i);
      expect(item.collection).not.toBe(LAYOUTS_SLUG);
      expect(item.to).not.toContain(`/collections/${LAYOUTS_SLUG}`);
    }
  });

  it("lists Missing fields under Checks, with the report's attention badge, hidden at 0", () => {
    const plugin = pageBuilder();
    const menu = plugin.contributes?.admin?.menu ?? [];
    const attention = (plugin.contributes?.dashboard?.attention ?? []).map(
      item => item.id
    );
    const checks = menu.filter(item => item.group === "checks");

    expect(checks.map(item => item.label)).toEqual(["Missing fields"]);
    const [bindings] = checks;
    expect(bindings?.badge).toEqual({
      attention: "page-builder/bindings-to-fix",
    });
    expect(bindings?.count).toBeUndefined();
    // Worth a visit only while a field is missing: left out of the panel
    // once the badge reads 0.
    expect(bindings?.hidesAtZero).toBe(true);
    expect(attention).toContain("page-builder/bindings-to-fix");
    expect(bindings?.requiredPermission).toBe("update-pages");
    // Every item is in a group: none is listed above the headings.
    expect(menu.filter(item => item.group === undefined)).toEqual([]);
  });

  it("lists Fonts after Settings, under Site, opening Settings on Fonts for those who may change the site's design", () => {
    const menu = pageBuilder().contributes?.admin?.menu ?? [];
    const site = menu.filter(item => item.group === "site");
    expect(site.map(item => item.label)).toEqual(["Settings", "Fonts"]);
    const fonts = site.at(-1);
    expect(fonts?.group).toBe("site");
    expect(fonts?.to).toBe(`${PAGES_PREFIX}/fonts`);
    // What changing Design asks, as every font route does.
    expect(fonts?.requiredPermission).toBe("update-site-style");
    expect(fonts?.count).toBeUndefined();
    expect(fonts?.badge).toBeUndefined();
  });

  it("opens the Fonts page, Settings on Fonts, registered under the permission its item asks", () => {
    const plugin = pageBuilder();
    const page = (plugin.contributes?.admin?.pages ?? []).find(
      candidate => candidate.path === "/fonts"
    );
    expect(page?.component).toBe(
      "@nextlyhq/plugin-page-builder/admin#FontsPage"
    );
    expect(page?.requiredPermission).toBe("update-site-style");
  });

  it("keeps Components on the plugin's own collection where a host keeps its store elsewhere", () => {
    // The item opens the plugin's own Components whichever store the editor
    // reads definitions from, so the number beside it counts that collection,
    // which the plugin still contributes.
    const plugin = pageBuilder({
      componentReadiness: { collection: "site-components" },
    });
    const components = (plugin.contributes?.admin?.menu ?? []).find(
      item => item.label === "Components"
    );
    expect(components?.to).toBe(`/admin/collections/${COMPONENTS_SLUG}`);
    expect(components?.count).toEqual({ collection: COMPONENTS_SLUG });
    expect(
      (plugin.contributes?.collections ?? []).map(collection => collection.slug)
    ).toContain(COMPONENTS_SLUG);
  });
});
