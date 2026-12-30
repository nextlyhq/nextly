/**
 * A field group writes a field's value as JSON wherever the column descriptor gives the field a
 * JSON column, and where a text column holds a JSON list.
 *
 * Three functions answer that question: one each for a collection's row, a Single's row and a field
 * group's. A type one of them leaves out reaches the database as a bare list, so the three are asked
 * about every built-in type here, holding one value and holding several.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { DATA_FIELD_TYPES } from "../../../../collections/fields/types";
import { isJsonFieldType } from "../../../collections/services/collection-utils";
import {
  clearFieldTypes,
  registerFieldType,
} from "../../../schema/field-types/field-type-registry";
import { shouldTreatAsJson as singleTreatsAsJson } from "../../../singles/services/single-utils";
import { isFieldGroupFieldType } from "../../storage/field-group-field-type";
import { shouldTreatAsJson } from "../field-group-utils";

afterEach(() => {
  clearFieldTypes();
});

const asField = (field: object) => field as unknown as FieldConfig;

/** The built-in types with a value of their own: a field group's instances have their own table. */
const TYPES = DATA_FIELD_TYPES.filter(type => !isFieldGroupFieldType(type));
/** The types that hold several values where the field says so. */
const SEVERAL = ["text", "number", "select", "relationship", "upload"];

const FIELDS = [
  ...TYPES.map(type => ({ type, hasMany: false })),
  ...SEVERAL.map(type => ({ type, hasMany: true })),
].map(field => ({ name: "v", relationTo: "posts", ...field }));

describe("whether a value is written as JSON", () => {
  it.each(FIELDS)(
    "is one answer for a collection, a Single and a field group: $type, several values $hasMany",
    field => {
      const inGroup = shouldTreatAsJson(asField(field));
      expect({
        collection: isJsonFieldType(field.type, field),
        single: singleTreatsAsJson(asField(field)),
      }).toEqual({ collection: inGroup, single: inGroup });
    }
  );

  it("is yes for each list of plain values", () => {
    const lists = [
      { type: "chips" },
      { type: "number", hasMany: true },
      { type: "text", hasMany: true },
      { type: "select", hasMany: true },
    ];
    expect(
      lists.map(field => shouldTreatAsJson(asField({ name: "v", ...field })))
    ).toEqual([true, true, true, true]);
  });

  it("goes by what a contributed type stores, whatever `hasMany` says", () => {
    const surfaces = ["entries", "singles", "components"] as const;
    for (const [type, storage] of [
      ["tally", "number"],
      ["handle", "text"],
      ["chart", "json"],
    ] as const) {
      registerFieldType({
        type,
        storage,
        component: `@acme/fields/admin#${type}`,
        surfaces: [...surfaces],
      });
    }
    const answer = (type: string, hasMany: boolean) =>
      shouldTreatAsJson(asField({ name: "v", type, hasMany }));

    expect([answer("tally", false), answer("tally", true)]).toEqual([
      false,
      false,
    ]);
    expect([answer("handle", false), answer("handle", true)]).toEqual([
      false,
      false,
    ]);
    expect([answer("chart", false), answer("chart", true)]).toEqual([
      true,
      true,
    ]);
  });
});
