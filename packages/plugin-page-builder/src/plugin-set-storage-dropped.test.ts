/**
 * Header & footer sets are gone, storage included: the plugin declares no
 * sets collection, a page no set field or "No header or footer" switch, and
 * the settings no default set, so a site's next migration drops the table and
 * columns. No screen, route or action of a set is declared either.
 */
import { describe, expect, it } from "vitest";

import { pageBuilder } from "./plugin";

/** The name the sets were kept under. */
const LAYOUTS_SLUG = "layouts";

/** The routes a set's screens and actions called, all removed. */
const REMOVED_SET_ROUTES = [
  "/layouts/:id/make-default",
  "/layouts/:id/remove",
  "/layouts/counts",
  "/layouts/:id/title",
  "/layouts/:id/duplicate",
  "/layouts/new",
  "/layouts/:id/areas/:area",
  "/layouts/areas/:area/component",
  "/default-layout/areas/:area",
  "/layouts/area-choices",
  "/default-layout/carry-over-notice",
  "/transfer/layouts/:id/export",
];

/** The admin components a set's screens were drawn with, all removed. */
const REMOVED_SET_COMPONENTS = [
  "SetBuilderView",
  "RemoveLayoutToolbarSlot",
  "LayoutListTools",
  "LayoutAreasField",
];

/** Every string anywhere in `value`, walked through objects and arrays. */
function stringsIn(value: unknown, seen = new Set<unknown>()): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null || seen.has(value)) return [];
  seen.add(value);
  return Object.values(value).flatMap(entry => stringsIn(entry, seen));
}

describe("the header & footer sets' screens", () => {
  it("are no view of the sets collection, and no toolbar slot", () => {
    const admin = pageBuilder().contributes?.admin;
    expect(admin?.views?.[LAYOUTS_SLUG]).toBeUndefined();
    expect(admin).not.toHaveProperty("entryFormToolbarSlot");
  });

  it("are named nowhere in what the plugin declares", () => {
    const named = stringsIn(pageBuilder());
    for (const component of REMOVED_SET_COMPONENTS) {
      expect(named.filter(text => text.endsWith(`#${component}`))).toEqual([]);
    }
  });

  it("call no route the plugin still serves", () => {
    const paths = (pageBuilder().contributes?.routes ?? []).map(
      route => route.path
    );
    expect(paths.filter(path => REMOVED_SET_ROUTES.includes(path))).toEqual([]);
    // The list a page's Header and Footer rows read stays.
    expect(paths).toContain("/layouts/area-components");
  });
});

/** The field names a contribution declares, at its top level. */
function fieldNames(
  entry: { fields?: readonly unknown[] } | undefined
): string[] {
  return (entry?.fields ?? []).flatMap(field =>
    typeof field === "object" && field !== null && "name" in field
      ? [String((field as { name: unknown }).name)]
      : []
  );
}

describe("the sets' storage", () => {
  const contributes = pageBuilder().contributes;

  it("declares no sets collection", () => {
    const slugs = (contributes?.collections ?? []).map(
      collection => collection.slug
    );
    expect(slugs).not.toContain(LAYOUTS_SLUG);
    // The control: the plugin's own collections are read here.
    expect(slugs).toContain("components");
  });

  it("gives a page no set field and no switch, keeping its own parts", () => {
    const pages = (contributes?.collections ?? []).find(
      collection => collection.slug === "pages"
    );
    const names = fieldNames(pages);
    expect(names).not.toContain("layout");
    expect(names).not.toContain("noHeaderFooter");
    expect(names).toEqual(expect.arrayContaining(["header", "footer"]));
  });

  it("keeps no default set in the settings, keeping the site's own parts", () => {
    const settings = (contributes?.singles ?? []).find(
      single => single.slug === "page-builder-settings"
    );
    const names = fieldNames(settings);
    for (const gone of [
      "defaultLayout",
      "seededLayout",
      "defaultLayoutChangedBy",
    ]) {
      expect(names).not.toContain(gone);
    }
    expect(names.length).toBeGreaterThan(0);
  });
});
