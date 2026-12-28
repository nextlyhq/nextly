/**
 * Where a collection's trail starts: at the plugin whose own main-menu entry
 * lists it, named as that entry is and linking where it opens, so the list,
 * its documents and the plugin's own pages share one parent; else nowhere in
 * particular, and the page keeps its usual first step.
 */
import { describe, expect, it } from "vitest";

import { collectionTrailRoot, trailStartSteps } from "../collection-trail-root";

const BUILDER = {
  name: "@acme/builder",
  placement: "standalone",
  collections: ["components", "sections"],
  appearance: { label: "Site Builder" },
};

/** Both as the admin's list has them: the plugin's own, so not in Content. */
const LISTED = [
  { name: "components", admin: { hidden: true } },
  { name: "sections", admin: { isPlugin: true } },
  { name: "pages" },
];

const landing = () => "/admin/plugins/acme-builder/overview";

describe("collectionTrailRoot", () => {
  it("starts at the plugin whose own entry lists the collection", () => {
    expect(
      collectionTrailRoot("components", [BUILDER], LISTED, landing)
    ).toEqual({
      label: "Site Builder",
      href: "/admin/plugins/acme-builder/overview",
    });
  });

  it("names the plugin by its name where it declares no label", () => {
    const { appearance: _unused, ...bare } = BUILDER;
    expect(
      collectionTrailRoot("sections", [bare], LISTED, landing)?.label
    ).toBe("@acme/builder");
  });

  it("draws the step without a link where nothing of the plugin opens for the reader", () => {
    expect(
      collectionTrailRoot("components", [BUILDER], LISTED, () => undefined)
    ).toEqual({ label: "Site Builder" });
  });

  it("has no root for a collection no plugin's own entry lists", () => {
    expect(
      collectionTrailRoot("posts", [BUILDER], LISTED, landing)
    ).toBeUndefined();
  });

  it("has no root for the plugin's collection that Content lists and its entry does not", () => {
    // The sidebar lights Content for it, by the same rule, so a trail through
    // the plugin would name a menu the page is not in.
    const withPages = { ...BUILDER, collections: ["components", "pages"] };
    expect(
      collectionTrailRoot("pages", [withPages], LISTED, landing)
    ).toBeUndefined();
    // The control: linked from the plugin's own menu, it sits there.
    const linked = {
      ...withPages,
      menu: [{ label: "Pages", to: "/admin/collections/pages" }],
    };
    expect(collectionTrailRoot("pages", [linked], LISTED, landing)?.label).toBe(
      "Site Builder"
    );
  });

  it("has no root where the plugin lives in another place, such as Settings", () => {
    expect(
      collectionTrailRoot(
        "components",
        [{ ...BUILDER, placement: "settings" }],
        LISTED,
        landing
      )
    ).toBeUndefined();
  });
});

describe("trailStartSteps", () => {
  const dashboard = { label: "Dashboard", href: "/admin" };

  it("starts at the plugin's step where the plugin holds the collection", () => {
    expect(
      trailStartSteps(
        { label: "Site Builder", href: "/admin/plugins/acme-builder" },
        "Components",
        dashboard
      )
    ).toEqual([{ label: "Site Builder", href: "/admin/plugins/acme-builder" }]);
  });

  it("starts at the page's usual step where no plugin holds it", () => {
    expect(trailStartSteps(undefined, "Posts", dashboard)).toEqual([dashboard]);
  });

  it("draws no step of its own where the plugin is named as its collection is, so a name never repeats", () => {
    expect(
      trailStartSteps(
        { label: "Forms", href: "/admin/collections/forms" },
        "Forms",
        dashboard
      )
    ).toEqual([]);
  });
});
