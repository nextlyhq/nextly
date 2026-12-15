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

import { PAGE_PART_WORDS, REUSE_FAMILY_WORDS } from "@nextlyhq/builder";

import { BUILDER_VIEW_PATH } from "../builder-view";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { pageBuilder } from "../plugin";

import { REUSE_COLUMN_LABEL, SITE_DEFAULT_MARK_LABEL } from "./admin";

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

describe("the libraries' Reuse column", () => {
  const columns = (plugin = pageBuilder()) =>
    (plugin.contributes?.admin?.contributions ?? []).filter(
      contribution =>
        contribution.kind === "column" && contribution.label === "Reuse"
    );

  it("marks Components, Header & footer and Collection templates Linked, and Saved sections Copy", () => {
    expect(columns()).toEqual([
      {
        id: "nextlyhq-plugin-page-builder.reuse-linked",
        kind: "column",
        place: "collection.list",
        collections: ["components", "layouts", "templates"],
        label: "Reuse",
        component: "@nextlyhq/plugin-page-builder/admin#LinkedMarkCell",
      },
      {
        id: "nextlyhq-plugin-page-builder.reuse-copy",
        kind: "column",
        place: "collection.list",
        collections: ["patterns"],
        label: "Reuse",
        component: "@nextlyhq/plugin-page-builder/admin#CopyMarkCell",
      },
    ]);
  });

  it("says the glossary's word for the column", () => {
    expect(REUSE_COLUMN_LABEL).toBe(REUSE_FAMILY_WORDS.reuse);
  });

  it("names the collections the plugin declares, so a host's rename moves the column with them", () => {
    // Core serves a contribution's collections under the renames of the
    // plugin that contributes them; the column names only slugs this plugin
    // contributes, so each one is followed.
    const plugin = pageBuilder();
    if (plugin.rename === undefined) throw new Error("expected rename");
    const renamed = plugin.rename({
      components: "site-parts",
      patterns: "ready-sections",
    });
    const own = (renamed.contributes?.collections ?? []).map(
      collection => collection.slug
    );
    const named = columns(renamed).flatMap(
      column => ("collections" in column ? column.collections : []) ?? []
    );
    expect(named.length).toBeGreaterThan(0);
    for (const slug of named) expect(own).toContain(slug);
    expect(renamed.renameMap).toEqual({
      components: "site-parts",
      patterns: "ready-sections",
    });
  });

  it("marks a host's own component store Linked, by its slug", () => {
    const linked = columns(
      pageBuilder({ componentReadiness: { collection: "site-blocks" } })
    )[0];
    expect(linked && "collections" in linked ? linked.collections : []).toEqual(
      ["site-blocks", "layouts", "templates"]
    );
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
