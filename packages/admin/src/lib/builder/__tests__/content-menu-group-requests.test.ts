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
});
