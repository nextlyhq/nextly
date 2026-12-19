/**
 * The Content menu group a Builder save sends: the review lists its change,
 * an update sends the group the form holds (so a definition read through the
 * older `sidebarGroup` is written back as `group`), sends an empty one only
 * when the person cleared it, and sends none for an entity that has no group,
 * so a save never wipes one it did not show. A create sends the chosen group.
 */
import { describe, expect, it } from "vitest";

import type { BuilderSettingsValues } from "@admin/components/features/schema-builder/BuilderSettingsModal";

import {
  collectionCreatePayload,
  singleCreatePayload,
} from "../create-request";
import { settingChanges } from "../settings-changes";
import {
  collectionEntityFromSettings,
  singleEntityFromSettings,
} from "../settings-to-manifest";
import {
  collectionSettingsUpdate,
  singleSettingsUpdate,
} from "../update-request";

const LOADED: BuilderSettingsValues = {
  singularName: "Product",
  pluralName: "Products",
  slug: "products",
  description: "",
  icon: "Box",
};

/** The group an update sends, from wherever its kind puts it. */
const UPDATES = [
  [
    "collection",
    (settings: BuilderSettingsValues, before: BuilderSettingsValues) =>
      collectionSettingsUpdate(settings, settingChanges(before, settings)),
    (payload: object) => payload,
  ],
  [
    "Single",
    (settings: BuilderSettingsValues, before: BuilderSettingsValues) =>
      singleSettingsUpdate(settings, settingChanges(before, settings)),
    (payload: object) => (payload as { admin?: object }).admin ?? {},
  ],
] as const;

describe("the Content menu group a Builder save sends", () => {
  it("lists a changed group in the review", () => {
    const chosen = { ...LOADED, group: "Shop" };
    expect(settingChanges(LOADED, chosen)).toEqual([
      { key: "group", label: "Content menu group", from: "", to: "Shop" },
    ]);
  });

  for (const [kind, update, where] of UPDATES) {
    it(`sends the group a ${kind}'s form holds, changed or not`, () => {
      const held = { ...LOADED, group: "Shop" };
      expect(where(update(held, held))).toMatchObject({ group: "Shop" });
    });

    it(`sends an empty group when a ${kind}'s group is cleared`, () => {
      const held = { ...LOADED, group: "Shop" };
      expect(where(update(LOADED, held))).toMatchObject({ group: "" });
    });

    it(`sends no group for a ${kind} that has none`, () => {
      expect(where(update(LOADED, LOADED))).not.toHaveProperty("group");
    });
  }

  it("creates a collection or Single with the chosen group", () => {
    const chosen = { ...LOADED, group: "Shop" };
    expect(collectionCreatePayload("products", chosen, []).group).toBe("Shop");
    expect(singleCreatePayload("products", chosen, []).admin).toMatchObject({
      group: "Shop",
    });
    expect(collectionCreatePayload("products", LOADED, [])).not.toHaveProperty(
      "group"
    );
    expect(
      singleCreatePayload("products", LOADED, []).admin
    ).not.toHaveProperty("group");
  });

  // The definition file's mirror replaces the entity it writes, so a group it
  // left out would be erased from the file the save had just written.
  it("carries the group into the definition file's mirror", () => {
    const chosen = { ...LOADED, group: "Shop" };
    expect(collectionEntityFromSettings("products", chosen, []).admin).toEqual(
      expect.objectContaining({ group: "Shop" })
    );
    expect(singleEntityFromSettings("products", chosen, []).admin).toEqual(
      expect.objectContaining({ group: "Shop" })
    );
    expect(
      collectionEntityFromSettings("products", LOADED, []).admin ?? {}
    ).not.toHaveProperty("group");
  });

  // The mirror's admin block replaces the stored one wherever the definition
  // is replayed, so it carries the entity's whole presentation: a partial
  // block would erase the rest, and a missing one could not clear a group.
  const STORED = {
    icon: "Package",
    hidden: true,
    order: 3,
    useAsTitle: "name",
    sidebarGroup: "shop",
  };

  it("mirrors the whole admin block with the group, dropping sidebarGroup", () => {
    const chosen = { ...LOADED, group: "Shop" };
    const saved = { admin: STORED, changes: settingChanges(LOADED, chosen) };
    for (const entity of [
      collectionEntityFromSettings("products", chosen, [], saved),
      singleEntityFromSettings("products", chosen, [], saved),
    ]) {
      expect(entity.admin).toEqual({
        icon: "Box",
        hidden: true,
        order: 3,
        useAsTitle: "name",
        group: "Shop",
      });
    }
  });

  it("mirrors a cleared group as an admin block without one, an older sidebarGroup's too", () => {
    const opened = { ...LOADED, group: "Shop" };
    const cleared = settingChanges(opened, LOADED);
    for (const stored of [
      { icon: "Box", group: "Shop" },
      { icon: "Box", sidebarGroup: "shop" },
    ]) {
      const saved = { admin: stored, changes: cleared };
      expect(
        collectionEntityFromSettings("products", LOADED, [], saved).admin
      ).toEqual({ icon: "Box" });
      expect(
        singleEntityFromSettings("products", LOADED, [], saved).admin
      ).toEqual({ icon: "Box" });
    }
  });

  // An older sidebarGroup whose name the menu could not give opens as no
  // group; a save that leaves the group alone keeps the alias as it is.
  it("keeps an older sidebarGroup a save did not change", () => {
    const described = { ...LOADED, description: "What the shop sells" };
    const saved = {
      admin: { icon: "Box", sidebarGroup: "shop" },
      changes: settingChanges(LOADED, described),
    };
    expect(
      collectionEntityFromSettings("products", described, [], saved).admin
    ).toEqual({ icon: "Box", sidebarGroup: "shop" });
    expect(
      singleEntityFromSettings("products", described, [], saved).admin
    ).toEqual({ icon: "Box", sidebarGroup: "shop" });
  });

  // Where the menu can't be read the settings open with no group and a save
  // sends none, so the definition keeps the grouping it had.
  it("keeps a stored group a save did not change", () => {
    const described = { ...LOADED, description: "What the shop sells" };
    const saved = {
      admin: { icon: "Box", group: "Shop" },
      changes: settingChanges(LOADED, described),
    };
    expect(
      collectionEntityFromSettings("products", described, [], saved).admin
    ).toEqual({ icon: "Box", group: "Shop" });
  });
});
