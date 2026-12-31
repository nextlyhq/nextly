/**
 * The Content menu group a Builder save sends: the review lists its change,
 * an update sends the group where the save changes it, an empty one where the
 * person cleared it, and an unchanged one only to write a group the
 * definition holds as the older `sidebarGroup` back as `group`. Otherwise it
 * sends none, so a save never puts back a group changed elsewhere since the
 * form read it. A create sends the chosen group.
 */
import { describe, expect, it } from "vitest";

import type { BuilderSettingsValues } from "@admin/components/features/schema-builder/BuilderSettingsModal";

import {
  collectionCreatePayload,
  singleCreatePayload,
} from "../create-request";
import { settingChanges } from "../settings-changes";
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
    (
      settings: BuilderSettingsValues,
      before: BuilderSettingsValues,
      stored?: object
    ) =>
      collectionSettingsUpdate(
        settings,
        settingChanges(before, settings),
        stored
      ),
    (payload: object) => payload,
  ],
  [
    "Single",
    (
      settings: BuilderSettingsValues,
      before: BuilderSettingsValues,
      stored?: object
    ) =>
      singleSettingsUpdate(settings, settingChanges(before, settings), stored),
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
    it(`sends the group a ${kind}'s save changes`, () => {
      const held = { ...LOADED, group: "Shop" };
      expect(where(update(held, LOADED, {}))).toMatchObject({ group: "Shop" });
    });

    it(`writes a ${kind}'s group held as the older sidebarGroup back as group`, () => {
      const held = { ...LOADED, group: "Shop" };
      expect(where(update(held, held, { sidebarGroup: "shop" }))).toMatchObject(
        { group: "Shop" }
      );
    });

    // The form reads the group from the Content menu's answer, which can be
    // older than the definition: sending it unchanged would put back a group
    // changed elsewhere since.
    it(`sends no unchanged group for a ${kind} whose definition names one`, () => {
      const held = { ...LOADED, group: "Shop" };
      expect(where(update(held, held, { group: "News" }))).not.toHaveProperty(
        "group"
      );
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
});
