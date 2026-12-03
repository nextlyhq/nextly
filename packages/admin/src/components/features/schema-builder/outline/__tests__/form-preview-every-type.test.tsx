/**
 * The Builder's form preview draws a control for every field type the
 * Builder offers, "Image or file" and "Link to entries" included, from the
 * fields as they stand, pending changes and all.
 *
 * @module components/features/schema-builder/outline/__tests__/form-preview-every-type.test
 */
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import {
  everyFieldType,
  everyFieldTypeGroups,
  everyFieldTypeLabel,
} from "../../__fixtures__/every-field-type";
import { FIELD_TYPES_CATALOG } from "../../field-picker-modal/field-types-catalog";
import { FormPreview } from "../FormPreview";

describe("the form preview of every field type", () => {
  it.each(FIELD_TYPES_CATALOG.map(entry => [entry.label, entry] as const))(
    "draws %s as a field of the form",
    (_label, entry) => {
      render(
        <FormPreview
          kind="field-group"
          fields={everyFieldType()}
          fieldGroups={everyFieldTypeGroups()}
          fieldGroupsLoad="loaded"
        />
      );
      expect(
        screen.getAllByText(everyFieldTypeLabel(entry.label)).length
      ).toBeGreaterThan(0);
    }
  );

  it("includes Image or file and Link to entries among them", () => {
    const labels = FIELD_TYPES_CATALOG.map(entry => entry.type);
    expect(labels).toEqual(expect.arrayContaining(["upload", "relationship"]));
  });
});
