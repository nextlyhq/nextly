/**
 * Where a collection's trail starts: at the plugin whose own main-menu entry
 * lists it, named as that entry is and linking where it opens, so the list,
 * its documents and the plugin's own pages share one parent; else nowhere in
 * particular, and the page keeps its usual first step.
 */
import { describe, expect, it } from "vitest";

import {
  collectionTrailRoot,
  trailStartSteps,
} from "../collection-trail-root";

const BUILDER = {
  name: "@acme/builder",
  placement: "standalone",
  collections: ["components", "sections"],
  appearance: { label: "Site Builder" },
};

const landing = () => "/admin/plugins/acme-builder/overview";

describe("collectionTrailRoot", () => {
  it("starts at the plugin whose own entry lists the collection", () => {
    expect(collectionTrailRoot("components", [BUILDER], landing)).toEqual({
      label: "Site Builder",
      href: "/admin/plugins/acme-builder/overview",
    });
  });

  it("names the plugin by its name where it declares no label", () => {
    const { appearance: _unused, ...bare } = BUILDER;
    expect(collectionTrailRoot("sections", [bare], landing)?.label).toBe(
      "@acme/builder"
    );
  });

  it("draws the step without a link where nothing of the plugin opens for the reader", () => {
    expect(
      collectionTrailRoot("components", [BUILDER], () => undefined)
    ).toEqual({ label: "Site Builder" });
  });

  it("has no root for a collection no plugin's own entry lists", () => {
    expect(collectionTrailRoot("posts", [BUILDER], landing)).toBeUndefined();
  });

  it("has no root where the plugin lives in another place, such as Settings", () => {
    expect(
      collectionTrailRoot(
        "components",
        [{ ...BUILDER, placement: "settings" }],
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
