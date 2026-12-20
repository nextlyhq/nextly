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

// Left out, a limit means "as it is", so the default has to be asked for or one set before stays.
describe("a settings save's number of versions kept", () => {
  for (const [kind, update] of BUILDERS) {
    it(`asks for the default by name, and sends any other limit, for a ${kind}`, () => {
      expect(update(LOADED, [])).toHaveProperty("versionsMaxPerDoc", null);
      expect(update({ ...LOADED, versionsMaxPerDoc: 10 }, [])).toHaveProperty(
        "versionsMaxPerDoc",
        10
      );
      expect(
        update({ ...LOADED, versionsMaxPerDoc: false }, [])
      ).toHaveProperty("versionsMaxPerDoc", false);
    });

    it(`says nothing of it for a ${kind} that keeps no history`, () => {
      expect(
        update({ ...LOADED, versions: false, versionsMaxPerDoc: 10 }, [])
      ).not.toHaveProperty("versionsMaxPerDoc");
    });
  }
});
