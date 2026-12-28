// The schema builder's Localized flags must survive serialization end-to-end —
// per-field advanced.localized and the collection-level i18n toggle.

import { describe, it, expect } from "vitest";

import type { BuilderField } from "../../../components/features/schema-builder/types";
import { convertToFieldDefinition } from "../field-transformers";
import { collectionCreatePayload } from "../create-request";
import { collectionSettingsUpdate } from "../update-request";

const field = (over: Partial<BuilderField> = {}): BuilderField => ({
  id: "f1",
  name: "heading",
  label: "Heading",
  type: "text",
  isSystem: false,
  validation: {},
  admin: { width: "100%" },
  ...over,
});

describe("localized flag serialization", () => {
  it("convertToFieldDefinition carries advanced.localized into the field definition", () => {
    const def = convertToFieldDefinition(
      field({ advanced: { localized: true } })
    );
    expect(def.localized).toBe(true);
  });

  // An untoggled field must NOT serialize an explicit `localized: false` —
  // that would override the backend's smart per-type default (text-like fields
  // localize by default). It must be undefined so the default applies.
  it("convertToFieldDefinition leaves localized undefined when the author didn't set it", () => {
    const def = convertToFieldDefinition(field());
    expect(def.localized).toBeUndefined();
  });

  it("convertToFieldDefinition keeps an explicit localized:false (author disabled it)", () => {
    const def = convertToFieldDefinition(
      field({ advanced: { localized: false } })
    );
    expect(def.localized).toBe(false);
  });

  const SETTINGS = {
    singularName: "Page",
    pluralName: "Pages",
    slug: "pages",
    description: "",
    icon: "FileText",
    status: false,
  };

  it("a create sends the i18n toggle, and the fields with their own flags", () => {
    const fields = [
      convertToFieldDefinition(field({ advanced: { localized: true } })),
    ];
    const sent = collectionCreatePayload(
      "pages",
      { ...SETTINGS, i18n: true },
      fields
    );
    expect(sent).toMatchObject({
      localized: true,
      fields: [{ name: "heading", localized: true }],
    });
  });

  it("a save sends the i18n toggle both on and off", () => {
    for (const i18n of [true, false]) {
      expect(
        collectionSettingsUpdate({ ...SETTINGS, i18n }, []).localized
      ).toBe(i18n);
    }
  });
});
