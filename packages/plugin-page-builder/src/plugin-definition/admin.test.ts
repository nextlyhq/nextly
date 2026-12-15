/**
 * The builder's document view as the plugin declares it: the view a
 * collection whose main field is a blocks field opens in first, and the words
 * the admin offers it by where a document opens elsewhere.
 *
 * Read from the plugin the factory returns, which is what the admin's
 * metadata publishes, so a declaration that drops either key, or a second
 * view that takes them, fails here rather than as pages quietly opening as
 * forms again.
 */
import { describe, expect, it } from "vitest";

import { PAGE_PART_WORDS } from "@nextlyhq/builder";

import { BUILDER_VIEW_PATH } from "../builder-view";
import { OVERVIEW_PAGE_HREF, PAGE_BUILDER_LABEL } from "../overview/contract";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { pageBuilder } from "../plugin";

import { USED_ON_LABEL } from "../admin/library-lists/used-on";

import { SITE_DEFAULT_MARK_LABEL, USED_ON_COLUMN_LABEL } from "./admin";

describe("the builder's document view", () => {
  const views = pageBuilder().contributes?.admin?.documentViews ?? [];

  it("opens first on a collection whose main field is a blocks field, worded 'Open in builder' elsewhere", () => {
    // Exactly one view, so "the builder" names one address and one label.
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      path: BUILDER_VIEW_PATH,
      fieldType: BLOCKS_TYPE,
      opensFirst: "mainField",
      openLabel: "Open in builder",
    });
  });

  it("opens the New page dialog from '+ New' on such a collection's list", () => {
    expect(views[0]?.createDialog).toBe(
      "@nextlyhq/plugin-page-builder/admin#NewPageCreateDialog"
    );
  });
});

describe("the libraries' Used on column", () => {
  const columns = (plugin = pageBuilder()) =>
    (plugin.contributes?.admin?.contributions ?? []).filter(
      contribution =>
        contribution.kind === "column" && contribution.label === "Used on"
    );

  it("says how many pages use each component and how many entries each template draws, and nothing on Sections", () => {
    expect(columns()).toEqual([
      {
        id: "nextlyhq-plugin-page-builder.component-used-on",
        kind: "column",
        place: "collection.list",
        collections: ["components"],
        label: "Used on",
        component: "@nextlyhq/plugin-page-builder/admin#ComponentUsedOnCell",
      },
      {
        id: "nextlyhq-plugin-page-builder.template-used-on",
        kind: "column",
        place: "collection.list",
        collections: ["templates"],
        label: "Used on",
        component: "@nextlyhq/plugin-page-builder/admin#TemplateUsedOnCell",
      },
    ]);
  });

  it("offers no Reuse column on any list", () => {
    expect(
      (pageBuilder().contributes?.admin?.contributions ?? []).filter(
        contribution =>
          contribution.kind === "column" && contribution.label === "Reuse"
      )
    ).toEqual([]);
  });

  it("names its column the way the cells' own module does", () => {
    expect(USED_ON_COLUMN_LABEL).toBe(USED_ON_LABEL);
  });

  it("names the collections the plugin declares, so a host's rename moves the column with them", () => {
    // Core serves a contribution's collections under the renames of the
    // plugin that contributes them; the column names only slugs this plugin
    // contributes, so each one is followed.
    const plugin = pageBuilder();
    if (plugin.rename === undefined) throw new Error("expected rename");
    const renamed = plugin.rename({
      components: "site-parts",
      templates: "page-templates",
    });
    const own = (renamed.contributes?.collections ?? []).map(
      collection => collection.slug
    );
    const named = columns(renamed).flatMap(
      column => ("collections" in column ? column.collections : []) ?? []
    );
    expect(named.length).toBeGreaterThan(0);
    for (const slug of named) expect(own).toContain(slug);
  });

  it("counts a host's own component store's rows, by its slug", () => {
    const counted = columns(
      pageBuilder({ componentReadiness: { collection: "site-blocks" } })
    )[0];
    expect(
      counted && "collections" in counted ? counted.collections : []
    ).toEqual(["site-blocks"]);
  });
});

describe("New ▾ on the Components list", () => {
  const menus = (plugin = pageBuilder()) =>
    (plugin.contributes?.admin?.contributions ?? []).filter(
      contribution =>
        contribution.id === "nextlyhq-plugin-page-builder.new-component-menu"
    );

  it("takes the list's New button's place, on the Components list alone, for readers who may create components", () => {
    const [menu] = menus();
    expect(menu).toMatchObject({
      kind: "block",
      place: "collection.list.actions",
      collections: ["components"],
      replaces: "create",
      component: "@nextlyhq/plugin-page-builder/admin#NewComponentMenu",
    });
    const permission = menu?.requiredPermission;
    expect(typeof permission).toBe("function");
    if (typeof permission !== "function") return;
    expect(
      permission({
        collection: (slug: string, action: string) => `${action}-${slug}`,
        single: (slug: string, action: string) => `${action}-${slug}`,
      } as never)
    ).toBe("create-components");
  });

  it("is not offered on a host's own component store, which has no Use as", () => {
    expect(
      menus(pageBuilder({ componentReadiness: { collection: "site-blocks" } }))
    ).toEqual([]);
  });
});

describe("the homepage on the Pages list", () => {
  const homepage = (plugin = pageBuilder()) =>
    (plugin.contributes?.admin?.contributions ?? []).filter(contribution =>
      contribution.id.includes("homepage")
    );

  it("adds a Homepage badge beside the title and Set as homepage… to the Pages list", () => {
    expect(homepage()).toEqual([
      expect.objectContaining({
        kind: "column",
        place: "collection.list",
        collections: ["pages"],
        label: "Homepage",
        component: "@nextlyhq/plugin-page-builder/admin#HomepageBadgeCell",
        beside: "title",
      }),
      expect.objectContaining({
        kind: "rowAction",
        place: "collection.list",
        collections: ["pages"],
        label: "Set as homepage…",
        action: {
          open: "@nextlyhq/plugin-page-builder/admin#SetHomepageRowAction",
        },
      }),
    ]);
  });

  it("adds neither where the site's code serves /", () => {
    expect(homepage(pageBuilder({ siteHomePage: "code" }))).toEqual([]);
  });

  it("names where the admin reads the homepage's held Delete and its Unpublish question, except where the code serves /", () => {
    expect(pageBuilder().contributes?.admin?.views?.pages).toEqual({
      actionHolds: { path: "/home-page/holds" },
    });
    expect(
      pageBuilder({ siteHomePage: "code" }).contributes?.admin?.views?.pages
    ).toBeUndefined();
  });
});

describe("the Components list's tabs and Site default mark", () => {
  const ofComponents = (plugin = pageBuilder()) =>
    (plugin.contributes?.admin?.contributions ?? []).filter(
      contribution =>
        contribution.id ===
          "nextlyhq-plugin-page-builder.component-use-as-tabs" ||
        contribution.id === "nextlyhq-plugin-page-builder.site-default-mark"
    );

  it("adds the tabs above the Components list, and the mark beside each component's name", () => {
    expect(ofComponents()).toEqual([
      {
        id: "nextlyhq-plugin-page-builder.component-use-as-tabs",
        kind: "block",
        place: "collection.list",
        collections: ["components"],
        component: "@nextlyhq/plugin-page-builder/admin#ComponentUseAsTabs",
        after: "toolbar",
      },
      {
        id: "nextlyhq-plugin-page-builder.site-default-mark",
        kind: "column",
        place: "collection.list",
        collections: ["components"],
        label: "Site default",
        component: "@nextlyhq/plugin-page-builder/admin#SiteDefaultMark",
        beside: "title",
      },
    ]);
  });

  it("says the glossary's word for the site's own header and footer", () => {
    expect(SITE_DEFAULT_MARK_LABEL).toBe(PAGE_PART_WORDS.siteDefault);
  });

  it("marks a host's own component store, by its slug, and adds no tabs to it: it has no Use as", () => {
    const contributions = ofComponents(
      pageBuilder({ componentReadiness: { collection: "site-blocks" } })
    );
    expect(contributions.map(contribution => contribution.id)).toEqual([
      "nextlyhq-plugin-page-builder.site-default-mark",
    ]);
    expect(
      "collections" in (contributions[0] ?? {})
        ? (contributions[0] as { collections?: string[] }).collections
        : undefined
    ).toEqual(["site-blocks"]);
  });
});

describe("where the Page Builder's breadcrumb starts", () => {
  it("is the plugin's own menu entry: its label, placed in the main menu, opening the overview, as its pages' breadcrumb starts", () => {
    const admin = pageBuilder().admin;
    expect(admin?.appearance?.label).toBe(PAGE_BUILDER_LABEL);
    expect(admin?.placement).toBe("standalone");
    expect(admin?.landing).toBe(OVERVIEW_PAGE_HREF);
  });
});
