/**
 * The definition an update writes keeps a collection's Content menu group as
 * written, so a replayed update artifact lists it under the same heading the
 * registry shows: "Online Shop", not "online shop".
 */
import { describe, expect, it } from "vitest";

import type { UiSchemaEntity } from "../../../../schemas/_zod/ui-schema";
import {
  adminAfterUpdate,
  entityAfterUpdate,
  singleAdminAfterUpdate,
  withContentMenuGroup,
} from "../update-save";

const previous = {
  slug: "products",
  fields: [],
  admin: { group: "Shop", icon: "Package" },
} as unknown as UiSchemaEntity;

describe("entityAfterUpdate", () => {
  it("keeps the group as written, without its surrounding spaces", () => {
    const after = entityAfterUpdate(previous, { group: " Online Shop " }, []);
    expect(after.admin).toMatchObject({
      group: "Online Shop",
      icon: "Package",
    });
  });

  it("leaves the group as it was when the update does not name one", () => {
    const after = entityAfterUpdate(previous, { icon: "Store" }, []);
    expect(after.admin).toMatchObject({ group: "Shop", icon: "Store" });
  });

  it("writes a saved group as `group` and drops the old `sidebarGroup`", () => {
    const legacy = {
      slug: "products",
      fields: [],
      admin: { sidebarGroup: "shop", icon: "Package" },
    } as unknown as UiSchemaEntity;
    const after = entityAfterUpdate(legacy, { group: "Shop" }, []);
    expect(after.admin).toMatchObject({ group: "Shop", icon: "Package" });
    expect(after.admin).not.toHaveProperty("sidebarGroup");
  });

  it("saves an empty group as no group, under the default heading", () => {
    const legacy = {
      slug: "products",
      fields: [],
      admin: { group: "Shop", sidebarGroup: "shop", icon: "Package" },
    } as unknown as UiSchemaEntity;
    const after = entityAfterUpdate(legacy, { group: "  " }, []);
    expect(after.admin).not.toHaveProperty("group");
    expect(after.admin).not.toHaveProperty("sidebarGroup");
    expect(after.admin).toMatchObject({ icon: "Package" });
  });

  it("keeps an old `sidebarGroup` when the update does not name a group", () => {
    const legacy = {
      slug: "products",
      fields: [],
      admin: { sidebarGroup: "shop", icon: "Package" },
    } as unknown as UiSchemaEntity;
    const after = entityAfterUpdate(legacy, { icon: "Store" }, []);
    expect(after.admin).toMatchObject({ sidebarGroup: "shop", icon: "Store" });
  });
});

describe("withContentMenuGroup", () => {
  it("writes a named group and drops `sidebarGroup`, keeping the rest", () => {
    expect(
      withContentMenuGroup({ sidebarGroup: "shop", icon: "Box" }, " Shop ")
    ).toEqual({ group: "Shop", icon: "Box" });
  });

  it("removes the group for an empty one", () => {
    expect(
      withContentMenuGroup({ group: "Shop", sidebarGroup: "shop" }, "")
    ).toEqual({});
  });

  it("changes nothing when no group is named", () => {
    const admin = { sidebarGroup: "shop" };
    expect(withContentMenuGroup(admin, undefined)).toBe(admin);
  });
});

// A Single's update and a field group's send their admin options as one object. Only a Single
// is listed in the Content menu, so only its update keeps the group as a collection's does.
describe("singleAdminAfterUpdate", () => {
  it("writes a Single's older sidebarGroup back as the group it sends", () => {
    expect(
      singleAdminAfterUpdate(
        { icon: "Box", sidebarGroup: "shop" },
        { icon: "Box", group: " Shop " }
      )
    ).toEqual({ icon: "Box", group: "Shop" });
  });

  it("saves a Single's empty group as no group, its older sidebarGroup too", () => {
    expect(
      singleAdminAfterUpdate(
        { icon: "Box", group: "Shop", sidebarGroup: "shop" },
        { group: "" }
      )
    ).toEqual({ icon: "Box" });
  });

  it("keeps a Single's older sidebarGroup when the update sends no group", () => {
    expect(
      singleAdminAfterUpdate(
        { icon: "Box", sidebarGroup: "shop" },
        { icon: "Star" }
      )
    ).toEqual({ icon: "Star", sidebarGroup: "shop" });
  });
});

describe("adminAfterUpdate", () => {
  it("lays a field group's options over its stored ones, a sent group included, as sent", () => {
    const stored = {
      category: "Layout",
      icon: "Box",
      group: "Kept",
      sidebarGroup: "kept",
    };
    expect(adminAfterUpdate(stored, { icon: "Grid", group: "" })).toEqual({
      category: "Layout",
      icon: "Grid",
      group: "",
      sidebarGroup: "kept",
    });
  });
});
