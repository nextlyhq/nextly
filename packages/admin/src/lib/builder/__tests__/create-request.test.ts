/**
 * The create a Schema Builder collection or Single is saved with carries the review workflow
 * chosen in its dialog, by slug, and no workflow key where none was chosen: every collection
 * starts with none unless a person picks one. The plausible broken creates: one that drops the
 * choice, or one that sends a key for "No workflow".
 */
import { describe, expect, it } from "vitest";

import type { BuilderSettingsValues } from "@admin/components/features/schema-builder/BuilderSettingsModal";

import {
  collectionCreatePayload,
  singleCreatePayload,
} from "../create-request";

const SETTINGS: BuilderSettingsValues = {
  singularName: "Special",
  pluralName: "Specials",
  slug: "specials",
  icon: "Star",
  status: true,
  versions: true,
};

describe("a Builder create's review workflow", () => {
  it("sends the workflow chosen, for a collection and a Single", () => {
    const chosen = { ...SETTINGS, workflow: "review" };
    expect(collectionCreatePayload("specials", chosen, []).workflow).toBe(
      "review"
    );
    expect(singleCreatePayload("home", chosen, []).workflow).toBe("review");
  });

  it("sends no workflow key where none was chosen", () => {
    for (const none of [undefined, null, ""]) {
      const settings = { ...SETTINGS, workflow: none };
      expect(
        collectionCreatePayload("specials", settings, [])
      ).not.toHaveProperty("workflow");
      expect(singleCreatePayload("home", settings, [])).not.toHaveProperty(
        "workflow"
      );
    }
  });
});
