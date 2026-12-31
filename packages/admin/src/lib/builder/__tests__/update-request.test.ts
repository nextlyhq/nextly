/**
 * A settings save of a saved collection or Single sends the review workflow only when the person
 * changed it in that save: never as a side effect of another setting, where the page's reading of
 * the workflow (none, for one that fell back or a read that doesn't name it) would remove the
 * workflow the definition names. The plausible broken save: `workflow: null` sent with every
 * save, or a change of the workflow left unsent.
 */
import { describe, expect, it } from "vitest";

import type { BuilderSettingsValues } from "@admin/components/features/schema-builder/BuilderSettingsModal";

import { settingChanges } from "../settings-changes";
import {
  collectionSettingsUpdate,
  fieldGroupSettingsUpdate,
  singleSettingsUpdate,
} from "../update-request";

/** As a page loads an entity whose workflow it reads as none. */
const LOADED: BuilderSettingsValues = {
  singularName: "Special",
  pluralName: "Specials",
  slug: "specials",
  description: "",
  icon: "Star",
  status: true,
  versions: true,
  workflow: null,
};

const BUILDERS = [
  ["collection", collectionSettingsUpdate],
  ["Single", singleSettingsUpdate],
] as const;

describe("a settings save's review workflow", () => {
  for (const [kind, update] of BUILDERS) {
    it(`sends no workflow for a ${kind} save that changes another setting`, () => {
      const saved = { ...LOADED, description: "Seasonal dishes" };
      expect(update(saved, settingChanges(LOADED, saved))).not.toHaveProperty(
        "workflow"
      );
    });

    it(`sends the workflow a ${kind} save changes, and null when it removes it`, () => {
      const chosen = { ...LOADED, workflow: "review" };
      expect(update(chosen, settingChanges(LOADED, chosen))).toMatchObject({
        workflow: "review",
      });
      expect(update(LOADED, settingChanges(chosen, LOADED))).toHaveProperty(
        "workflow",
        null
      );
    });
  }
});

// Left out, a setting means "as it is": sent where the save did not change it, what the page shows
// for an unset one would be stored as if chosen.
describe("a settings save's icon, category and number of versions kept", () => {
  const sent = (
    update: (typeof BUILDERS)[number][1],
    before: BuilderSettingsValues,
    after: BuilderSettingsValues
  ) => update(after, settingChanges(before, after));

  for (const [kind, update] of BUILDERS) {
    it(`sends none of them for a ${kind} save that changes another setting`, () => {
      const loaded = { ...LOADED, icon: "", versionsMaxPerDoc: 50 };
      const updates = sent(update, loaded, { ...loaded, description: "New" });
      expect(updates).toMatchObject({ description: "New", versions: true });
      expect(updates).not.toHaveProperty("icon");
      expect(updates).not.toHaveProperty("admin");
      expect(updates).not.toHaveProperty("versionsMaxPerDoc");
    });

    it(`sends the icon a ${kind} save chooses`, () => {
      const updates = sent(
        update,
        { ...LOADED, icon: "" },
        { ...LOADED, icon: "Link" }
      );
      expect(updates).toMatchObject(
        kind === "collection" ? { icon: "Link" } : { admin: { icon: "Link" } }
      );
    });

    it(`sends the limit a ${kind} save changes, and the default by name`, () => {
      const ten = { ...LOADED, versionsMaxPerDoc: 10 };
      const unlimited = { ...LOADED, versionsMaxPerDoc: false as const };
      expect(sent(update, LOADED, ten)).toHaveProperty("versionsMaxPerDoc", 10);
      expect(sent(update, ten, unlimited)).toHaveProperty(
        "versionsMaxPerDoc",
        false
      );
      expect(sent(update, ten, LOADED)).toHaveProperty(
        "versionsMaxPerDoc",
        null
      );
    });

    // Turned off and on again on one page, the limit it still shows is unchanged, and the server
    // gives a history turned on the default where none is sent.
    it.each([
      ["no limit", false, false],
      ["a number", 10, 10],
      ["the default", undefined, null],
    ] as const)(
      `sends the limit shown where a ${kind} save turns its history on (%s)`,
      (_name, shown, expected) => {
        const off = { ...LOADED, versions: false, versionsMaxPerDoc: shown };
        expect(sent(update, off, { ...off, versions: true })).toHaveProperty(
          "versionsMaxPerDoc",
          expected
        );
      }
    );

    it(`says nothing of the limit for a ${kind} that keeps no history`, () => {
      const off = { ...LOADED, versions: false, versionsMaxPerDoc: 10 };
      expect(sent(update, LOADED, off)).not.toHaveProperty("versionsMaxPerDoc");
    });
  }

  it("sends a field group's icon and category only where the save changes them", () => {
    const loaded: BuilderSettingsValues = {
      singularName: "Hero",
      slug: "hero",
      icon: "",
      category: "Layout",
    };
    const save = (after: BuilderSettingsValues) =>
      fieldGroupSettingsUpdate(after, settingChanges(loaded, after));
    expect(save({ ...loaded, singularName: "Banner" })).toEqual({
      label: "Banner",
      description: undefined,
    });
    expect(save({ ...loaded, icon: "Star" })).toMatchObject({
      admin: { icon: "Star" },
    });
    expect(save({ ...loaded, category: "" }).admin).toEqual({ category: "" });
  });
});
