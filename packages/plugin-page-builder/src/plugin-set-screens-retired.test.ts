/**
 * Header & footer sets are carried over to each page's own header and footer,
 * and their screens and write routes are gone with them: nothing the plugin
 * declares opens a set's screen or calls a set's route, so no control in the
 * admin leads to one. The sets' storage stays declared (`collections/layouts`)
 * until a later release removes it, and the carry-over still reads it.
 */
import { describe, expect, it } from "vitest";

import { LAYOUTS_SLUG, layoutsCollection } from "./collections/layouts";
import { pageBuilder } from "./plugin";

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
    const named = stringsIn(pageBuilder()).concat(
      stringsIn(layoutsCollection())
    );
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

describe("the sets' storage", () => {
  it("stays declared, with the same fields, so no migration drops it", () => {
    expect(
      layoutsCollection().fields.map(field =>
        "name" in field ? field.name : undefined
      )
    ).toEqual(["title", "slug", "description", "areas"]);
  });
});
